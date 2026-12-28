// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signAutomationRequest } from "../../../convex/lib/signatures";
import { NOON_SECONDS, SECRET, WINDOW_MS, postRawSigned } from "../../automation/support";
import {
  MIDNIGHT_END,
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
  seedWorld,
  setClock,
  type OverdueItemRow,
  type T,
} from "../../overdue/support";

/*
 * The overdue query and the reminder write-back through the signed HTTP routes, in
 * the Convex test runtime with the test signer (REQ-031-AC2, AC3, AC5, AC6). The
 * clock is fixed at 2026-12-28 12:00:00Z. convex-test runs each transaction at
 * max(clock, last commit + 1 ms), so exact timestamps are asserted within a small
 * window.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

type Page = { ok: boolean; schemaVersion: number; reminderDateUtc: string; items: OverdueItemRow[]; nextCursor: string | null };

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

// What the workflow sends after it has handled one item: the reminder key is the idempotency key.
function writebackFor(item: OverdueItemRow, overrides: Record<string, unknown> = {}) {
  return reminderBody(item.requestId, {
    eventId: `rem_${item.requestId}`,
    idempotencyKey: item.reminderKey,
    ...overrides,
  });
}

describe("REQ-031-AC2: the signed query returns only currently overdue, unreturned loans", () => {
  it("answers the contract page with the overdue loans and nothing else", async () => {
    const { t, world } = await setup();
    const due = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedLoan(t, world, { status: "approved", endDate: TODAY });
    await seedLoan(t, world, { status: "approved", endDate: TOMORROW });
    await seedLoan(t, world, { status: "returned", endDate: "2026-12-10", returnedAt: NOON });
    await seedLoan(t, world, { status: "pending", endDate: "2026-12-10" });
    await seedLoan(t, world, { status: "declined", endDate: "2026-12-10" });

    const response = await postNow(t, PATHS.overdueQuery, queryBody());
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/json");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      schemaVersion: 1,
      reminderDateUtc: TODAY,
      items: [
        {
          reminderKey: `${due}:${TODAY}`,
          requestId: due,
          toolName: "Cordless drill",
          endDate: YESTERDAY,
          recipientUserId: world.borrowerId,
        },
      ],
      nextCursor: null,
    });
  });

  it("holds no contact detail, lender reference or tool id in the answer", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const { text } = await queryPage(t);
    for (const hidden of [world.ownerId, world.toolId, "user_synthetic", "issuer", "email", "phone", "address"]) {
      expect(text, hidden).not.toContain(hidden);
    }
  });

  it("pages with the cursor it hands out, covering every loan once", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-03", "2026-12-03", "2026-12-10", "2026-12-27"]);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof queryPage>> = await queryPage(t, { limit: 2, ...(cursor === null ? {} : { cursor }) });
      expect(page.status).toBe(200);
      seen.push(...page.body.items.map((item) => item.requestId));
      cursor = page.body.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(ids);
  });

  it("refuses an invalid cursor with a stable code and no data", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    for (const cursor of ["abc-1", "c1_zz", "c1_6162", "c2_6162", "bad cursor!", "x".repeat(129), ""]) {
      const answer = await readJson(await postNow(t, PATHS.overdueQuery, queryBody({ cursor })));
      expect(answer.status, cursor).toBe(400);
      expect(answer.body, cursor).toEqual(refusal("INVALID_PAYLOAD"));
      expect(answer.text, cursor).not.toContain(id);
    }
  });

  it("n8n cannot choose the date or say that a loan is overdue", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    for (const extra of [
      { reminderDateUtc: "2030-01-01" },
      { today: "2030-01-01" },
      { now: 1_900_000_000_000 },
      { overdue: true },
      { status: "approved" },
      { ownerId: "x" },
      { role: "admin" },
    ]) {
      const answer = await readJson(await postNow(t, PATHS.overdueQuery, queryBody(extra)));
      expect(answer.status, JSON.stringify(extra)).toBe(400);
      expect(answer.body, JSON.stringify(extra)).toEqual(refusal("INVALID_PAYLOAD"));
    }
    expect((await queryPage(t)).body.reminderDateUtc).toBe(TODAY);
  });

  it("selects by the server's UTC clock: not overdue at 23:59:59, overdue from 00:00:00.000Z", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: TODAY });

    setClock(MIDNIGHT_END);
    const before = await queryPage(t);
    expect(before.body).toMatchObject({ reminderDateUtc: TODAY, items: [] });

    setClock(MIDNIGHT_START);
    const after = await queryPage(t);
    expect(after.body.reminderDateUtc).toBe(TOMORROW);
    expect(after.body.items.map((item) => item.reminderKey)).toEqual([`${id}:${TOMORROW}`]);
  });

  it("the key is the same on every call for the same loan and day", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const first = await queryPage(t);
    // Asked again while the reservation holds, the loan is not offered; asked again
    // once it has ended, it is offered again under the same key.
    expect((await queryPage(t)).body.items).toEqual([]);
    setClock(NOON + THIRTY_MINUTES + 60_000);
    const second = await queryPage(t);
    expect(second.body).toEqual(first.body);
  });
});

describe("REQ-031-AC6: the signed query reserves the loans it returns", () => {
  it("two overlapping runs are not handed the same loan while the reservation is valid", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    const runA = await queryPage(t, { limit: 2 });
    const runB = await queryPage(t, { limit: 2 });
    expect(runA.body.items.map((item) => item.requestId)).toEqual([ids[0], ids[1]]);
    expect(runB.body.items.map((item) => item.requestId)).toEqual([ids[2]]);
    expect(await reminderOutcomes(t)).toEqual(["reserved", "reserved", "reserved"]);
  });

  it("the answer has the same shape as before: the reservation adds nothing to it", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const { body, text } = await queryPage(t);
    expect(Object.keys(body).sort()).toEqual(["items", "nextCursor", "ok", "reminderDateUtc", "schemaVersion"]);
    expect(Object.keys(body.items[0]).sort()).toEqual(["endDate", "recipientUserId", "reminderKey", "requestId", "toolName"]);
    expect(text).not.toMatch(/reserv/i);
  });

  it("offers the loan again after the reservation has expired, on the same row, and not before", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await queryPage(t);
    const [row] = await reminderRows(t);
    const expiry = row.reservedUntil as number;
    expect(expiry).toBeGreaterThanOrEqual(NOON + THIRTY_MINUTES);
    expect(expiry).toBeLessThanOrEqual(NOON + THIRTY_MINUTES + WINDOW_MS);

    // The exact millisecond of the expiry is tested on the mutation (tests/overdue),
    // where the time is passed in. Here the clock is a whole second either side, since
    // convex-test may commit a few milliseconds after the clock it was given.
    setClock(expiry - 1000);
    expect((await queryPage(t)).body.items).toEqual([]);

    setClock(expiry + 1000);
    const again = await queryPage(t);
    expect(again.body.items.map((item) => item.requestId)).toEqual([id]);
    const rows = await reminderRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toBe(row._id);
    expect(rows[0].reservedUntil).toBeGreaterThanOrEqual(expiry + 1000 + THIRTY_MINUTES);
  });

  it("a write-back after the reservation records the outcome on the same row and clears the expiry", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = (await queryPage(t)).body.items[0];
    const [reserved] = await reminderRows(t);
    expect(reserved).toMatchObject({ outcome: "reserved", reminderKey: item.reminderKey });
    expect(reserved.reservedUntil).toBeDefined();

    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item)));
    expect(answer).toMatchObject({ status: 200, body: { ok: true, outcome: "recorded" } });

    const rows = await reminderRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toBe(reserved._id);
    expect(rows[0]).toMatchObject({ outcome: "sent", providerRef: "msg-0001", reminderKey: item.reminderKey });
    expect(rows[0].reservedUntil).toBeUndefined();
  });

  it("a write-back that arrives after the reservation has expired still records on the reserved row", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = (await queryPage(t)).body.items[0];
    const [reserved] = await reminderRows(t);
    setClock(NOON + 2 * THIRTY_MINUTES);
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item)));
    expect(answer.status).toBe(200);
    const rows = await reminderRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toBe(reserved._id);
    expect(rows[0].outcome).toBe("sent");
  });

  it.each([
    ["sent", {}],
    ["failed", { outcome: "failed", providerRef: undefined, errorCode: "SMTP_DOWN" }],
    ["skipped", { outcome: "skipped", providerRef: undefined }],
  ])("a recorded %s outcome keeps the loan out for the rest of the day, even after the reservation time", async (outcome, change) => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = (await queryPage(t)).body.items[0];
    await postNow(t, PATHS.remindersWriteback, writebackFor(item, change));
    expect(await reminderOutcomes(t)).toEqual([outcome]);
    setClock(NOON + 3 * THIRTY_MINUTES);
    expect((await queryPage(t)).body.items).toEqual([]);
    expect(await reminderOutcomes(t)).toEqual([outcome]);
  });

  it("a write-back for a loan that was never offered still records, as before", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, reminderBody(id)));
    expect(answer).toMatchObject({ status: 200, body: { ok: true, outcome: "recorded" } });
    const rows = await reminderRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "sent", reminderKey: `${id}:${TODAY}` });
    expect(rows[0].reservedUntil).toBeUndefined();
  });
});

describe("REQ-031-AC2: the server time reaches the selection from the HTTP action", () => {
  it("each call uses the time it is made at: the reminder date follows the server clock across days", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: "2026-12-20" });
    const monday = await queryPage(t);
    setClock(Date.parse("2026-12-29T09:00:00.000Z"));
    const tuesday = await queryPage(t);
    expect(monday.body.reminderDateUtc).toBe(TODAY);
    expect(tuesday.body.reminderDateUtc).toBe(TOMORROW);
    expect(monday.body.items.map((item) => item.reminderKey)).toEqual([`${id}:${TODAY}`]);
    expect(tuesday.body.items.map((item) => item.reminderKey)).toEqual([`${id}:${TOMORROW}`]);
  });

  it("a cursor from the previous UTC day is refused with INVALID_PAYLOAD and reserves nothing", async () => {
    const { t, world } = await setup();
    await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    setClock(MIDNIGHT_END);
    const first = await queryPage(t, { limit: 1 });
    expect(first.body.reminderDateUtc).toBe(TODAY);
    const cursor = first.body.nextCursor as string;
    expect(cursor).not.toBeNull();
    const before = await reminderRows(t);

    setClock(MIDNIGHT_START);
    const answer = await readJson(await postNow(t, PATHS.overdueQuery, queryBody({ cursor })));
    expect(answer).toMatchObject({ status: 400, body: refusal("INVALID_PAYLOAD") });
    expect(await reminderRows(t)).toEqual(before);

    // Starting the new day's run from the top works.
    const fresh = await queryPage(t, { limit: 1 });
    expect(fresh.status).toBe(200);
    expect(fresh.body.reminderDateUtc).toBe(TOMORROW);
  });

  it("the cursor handed out names the date of the run and nothing else about the loan", async () => {
    const { t, world } = await setup();
    const ids = await seedApprovedLoans(t, world, ["2026-12-01", "2026-12-02"]);
    const cursor = (await queryPage(t, { limit: 1 })).body.nextCursor as string;
    expect(cursor.startsWith(`${TODAY}_`)).toBe(true);
    expect(cursor).not.toContain(ids[0]);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
  });
});

describe("the query is refused unless it is correctly signed", () => {
  async function seeded() {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    return { t, id };
  }

  async function signedForAnotherRoute(t: T) {
    const body = queryBody();
    const signed = await signAutomationRequest({
      secret: SECRET,
      timestampSeconds: NOON_SECONDS,
      eventId: String(body.eventId),
      method: "POST",
      path: PATHS.failures,
      body,
    });
    if (!signed.ok) throw new Error("could not sign");
    return t.fetch(PATHS.overdueQuery, { method: "POST", headers: signed.value.headers, body: signed.value.body });
  }

  // Signed with matching ids, then only the event id header is replaced.
  async function signedWithTamperedEventHeader(t: T, headerEventId: string) {
    const body = queryBody();
    const signed = await signAutomationRequest({
      secret: SECRET,
      timestampSeconds: NOON_SECONDS,
      eventId: String(body.eventId),
      method: "POST",
      path: PATHS.overdueQuery,
      body,
    });
    if (!signed.ok) throw new Error("could not sign");
    return t.fetch(PATHS.overdueQuery, {
      method: "POST",
      headers: { ...signed.value.headers, "X-LendLoop-Event-Id": headerEventId },
      body: signed.value.body,
    });
  }

  // The signature covers the mismatched header value, so only the event id is wrong.
  async function signedWithMismatchedEventHeader(t: T, headerEventId: string) {
    const body = queryBody();
    const signed = await signAutomationRequest({
      secret: SECRET,
      timestampSeconds: NOON_SECONDS,
      eventId: String(body.eventId),
      method: "POST",
      path: PATHS.overdueQuery,
      body,
    });
    if (!signed.ok) throw new Error("could not sign");
    return postRawSigned(t, PATHS.overdueQuery, signed.value.body, { eventId: headerEventId });
  }

  it("refuses a request with no signature headers", async () => {
    const { t, id } = await seeded();
    const response = await t.fetch(PATHS.overdueQuery, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(queryBody()),
    });
    const answer = await readJson(response);
    expect(answer.status).toBe(400);
    expect(answer.body).toEqual(refusal("INVALID_HEADERS"));
    expect(answer.text).not.toContain(id);
  });

  it.each([
    ["another secret", (t: T) => postSigned(t, PATHS.overdueQuery, queryBody(), { secret: `${SECRET}x` }), 401, "INVALID_SIGNATURE"],
    [
      "a flipped signature",
      (t: T) => postSigned(t, PATHS.overdueQuery, queryBody(), { headers: { "X-LendLoop-Signature": `v1=${"0".repeat(64)}` } }),
      401,
      "INVALID_SIGNATURE",
    ],
    ["a signature made for another route", (t: T) => signedForAnotherRoute(t), 401, "INVALID_SIGNATURE"],
    [
      "a stale timestamp",
      (t: T) => postSigned(t, PATHS.overdueQuery, queryBody(), { timestampSeconds: NOON_SECONDS - 301 }),
      401,
      "STALE_TIMESTAMP",
    ],
    [
      "a future timestamp",
      (t: T) => postSigned(t, PATHS.overdueQuery, queryBody(), { timestampSeconds: NOON_SECONDS + 301 }),
      401,
      "STALE_TIMESTAMP",
    ],
    [
      "a wrong media type",
      (t: T) => postSigned(t, PATHS.overdueQuery, queryBody(), { headers: { "Content-Type": "text/plain" } }),
      415,
      "UNSUPPORTED_MEDIA_TYPE",
    ],
    [
      "an event id header changed after signing",
      (t: T) => signedWithTamperedEventHeader(t, "evt_other_1"),
      401,
      "INVALID_SIGNATURE",
    ],
    [
      "an event id header that differs from the body, validly signed",
      (t: T) => signedWithMismatchedEventHeader(t, "evt_other_1"),
      400,
      "EVENT_ID_MISMATCH",
    ],
  ])("refuses %s and returns no loan data", async (_name, send, status, code) => {
    const { t, id } = await seeded();
    const answer = await readJson(await send(t));
    expect(answer.status).toBe(status);
    expect(answer.body).toEqual(refusal(code));
    expect(answer.text).not.toContain(id);
  });

  it("answers 503 and no data when no secret is configured", async () => {
    vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", "");
    const { t, id } = await seeded();
    const answer = await readJson(await postSigned(t, PATHS.overdueQuery, queryBody()));
    expect(answer.status).toBe(503);
    expect(answer.body).toEqual(refusal("AUTOMATION_NOT_CONFIGURED"));
    expect(answer.text).not.toContain(id);
  });

  it("does not answer GET", async () => {
    const { t } = await seeded();
    expect((await t.fetch(PATHS.overdueQuery, { method: "GET" })).status).toBe(404);
  });
});

describe("REQ-031-AC3, AC5, AC6: the reminder is recorded once per loan and day", () => {
  async function firstItem(t: T) {
    const page = await queryPage(t);
    expect(page.body.items.length).toBeGreaterThan(0);
    return page.body.items[0];
  }

  it("records the reminder under its deterministic key and stops offering the loan today", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = await firstItem(t);

    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item)));
    expect(answer).toMatchObject({ status: 200, body: { ok: true, outcome: "recorded" } });

    const rows = await reminderRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      requestId: item.requestId,
      reminderDateUtc: TODAY,
      reminderKey: item.reminderKey,
      outcome: "sent",
      providerRef: "msg-0001",
    });
    expect(rows[0].receivedAt).toBeGreaterThanOrEqual(NOON);
    expect(rows[0].receivedAt).toBeLessThanOrEqual(NOON + WINDOW_MS);

    expect((await queryPage(t)).body.items).toEqual([]);
  });

  it("stores a receipt of the write-back that holds a hash and no body", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = await firstItem(t);
    await postNow(t, PATHS.remindersWriteback, writebackFor(item));
    const receipts = await receiptRows(t);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      operation: "reminders.writeback",
      idempotencyKey: item.reminderKey,
      responseStatus: 200,
      outcome: "recorded",
    });
    expect(receipts[0].canonicalPayloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(receipts[0])).not.toContain("msg-0001");
  });

  it("running the whole cycle again does not create a second record", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    await seedLoan(t, world, { status: "approved", endDate: "2026-12-20" });

    for (let run = 0; run < 3; run += 1) {
      const page = await queryPage(t);
      for (const item of page.body.items) {
        const answer = await postNow(t, PATHS.remindersWriteback, writebackFor(item));
        expect(answer.status).toBe(200);
      }
      expect(page.body.items).toHaveLength(run === 0 ? 2 : 0);
    }
    expect(await reminderRows(t)).toHaveLength(2);
    expect(await receiptRows(t)).toHaveLength(2);
  });

  it("a replay of the same write-back returns the stored result and changes nothing", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = await firstItem(t);
    const body = writebackFor(item);

    const first = await readJson(await postNow(t, PATHS.remindersWriteback, body));
    const rowsAfterFirst = await reminderRows(t);
    // A retry after a timeout: same body, a new timestamp and so a new signature.
    const replay = await readJson(await postSigned(t, PATHS.remindersWriteback, body, { timestampSeconds: NOON_SECONDS + 30 }));
    expect(replay).toMatchObject({ status: 200, body: first.body });
    expect(await reminderRows(t)).toEqual(rowsAfterFirst);
    expect(await receiptRows(t)).toHaveLength(1);
  });

  it("refuses the same key with a different body and leaves the record as it was", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = await firstItem(t);
    await postNow(t, PATHS.remindersWriteback, writebackFor(item));
    const before = await reminderRows(t);

    for (const change of [
      { outcome: "failed", providerRef: undefined, errorCode: "SMTP_DOWN" },
      { outcome: "skipped", providerRef: undefined },
      { providerRef: "msg-0002" },
    ]) {
      const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item, change)));
      expect(answer.status, JSON.stringify(change)).toBe(409);
      expect(answer.body, JSON.stringify(change)).toEqual(refusal("IDEMPOTENCY_KEY_REUSED"));
    }
    expect(await reminderRows(t)).toEqual(before);
    expect(await receiptRows(t)).toHaveLength(1);
  });

  it("refuses a second reminder for the same loan and day under a different key", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = await firstItem(t);
    await postNow(t, PATHS.remindersWriteback, writebackFor(item));

    const second = writebackFor(item, { eventId: "rem_second_try", idempotencyKey: "second-key-1" });
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, second));
    expect(answer).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
    expect(await reminderRows(t)).toHaveLength(1);
    expect(await receiptRows(t)).toHaveLength(1);
  });

  // convex-test runs the two mutations one after the other, so this does not show true
  // concurrency. What it shows is the rule that makes concurrency safe: the check for an
  // existing row and the write are one mutation, so whichever runs second finds the
  // outcome the first one recorded. Convex's own conflict handling for two transactions
  // that read the same index range is not exercised here.
  it("two write-backs for one loan and day under different keys, sent at once, record one outcome and refuse the other", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = await firstItem(t);
    const [a, b] = await Promise.all([
      postNow(t, PATHS.remindersWriteback, writebackFor(item, { eventId: "rem_race_a", idempotencyKey: "race-a" })),
      postNow(t, PATHS.remindersWriteback, writebackFor(item, { eventId: "rem_race_b", idempotencyKey: "race-b" })),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await reminderRows(t)).toHaveLength(1);
    expect(await receiptRows(t)).toHaveLength(1);
  });

  it("the same loan is a new reminder on the next UTC day, under a new key", async () => {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const today = await firstItem(t);
    await postNow(t, PATHS.remindersWriteback, writebackFor(today));

    setClock(Date.parse("2026-12-29T09:00:00.000Z"));
    const nextDay = await firstItem(t);
    expect(nextDay.requestId).toBe(today.requestId);
    expect(nextDay.reminderKey).toBe(`${today.requestId}:${TOMORROW}`);
    expect(nextDay.reminderKey).not.toBe(today.reminderKey);

    const answer = await postNow(
      t,
      PATHS.remindersWriteback,
      writebackFor(nextDay, { reminderDateUtc: TOMORROW, eventId: "rem_next_day" }),
    );
    expect(answer.status).toBe(200);
    expect((await reminderRows(t)).map((row) => row.reminderDateUtc).sort()).toEqual([TODAY, TOMORROW]);
  });
});

describe("a failed reminder", () => {
  async function failedToday() {
    const { t, world } = await setup();
    await seedLoan(t, world, { status: "approved", endDate: YESTERDAY });
    const item = (await queryPage(t)).body.items[0];
    const answer = await postNow(
      t,
      PATHS.remindersWriteback,
      writebackFor(item, { outcome: "failed", providerRef: undefined, errorCode: "SMTP_DOWN" }),
    );
    return { t, item, answer };
  }

  it("is recorded with its error code", async () => {
    const { t, item, answer } = await failedToday();
    expect(answer.status).toBe(200);
    const [row] = await reminderRows(t);
    expect(row).toMatchObject({ requestId: item.requestId, reminderDateUtc: TODAY, outcome: "failed", errorCode: "SMTP_DOWN" });
  });

  it("is not offered again, and not accepted again, on the same UTC day", async () => {
    const { t, item } = await failedToday();
    expect((await queryPage(t)).body.items).toEqual([]);
    const retry = await readJson(
      await postNow(t, PATHS.remindersWriteback, writebackFor(item, { eventId: "rem_retry", idempotencyKey: "retry-key-1" })),
    );
    expect(retry).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
    expect(await reminderRows(t)).toHaveLength(1);
  });

  it("is offered again on the next UTC day, while the loan is still out", async () => {
    const { t, item } = await failedToday();
    setClock(Date.parse("2026-12-29T09:00:00.000Z"));
    const page = await queryPage(t);
    expect(page.body.items.map((entry) => entry.requestId)).toEqual([item.requestId]);
  });
});

describe("the write-back rechecks the stored loan", () => {
  async function offered(overrides: { endDate?: string } = {}) {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: overrides.endDate ?? YESTERDAY });
    const item = (await queryPage(t)).body.items[0];
    expect(item.requestId).toBe(id);
    return { t, world, id, item };
  }

  it("refuses a loan that was returned on an earlier day than the reminder", async () => {
    const { t, id, item } = await offered();
    await t.run(async (ctx) => ctx.db.patch(id, { status: "returned", returnedAt: Date.parse("2026-12-27T18:00:00.000Z") }));
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item)));
    expect(answer).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
    // Only the reservation made when the loan was offered is left: no outcome was recorded.
    expect(await reminderOutcomes(t)).toEqual(["reserved"]);
    expect(await receiptRows(t)).toEqual([]);
  });

  it("accepts a loan that was returned on the reminder day itself", async () => {
    const { t, id, item } = await offered();
    await t.run(async (ctx) => ctx.db.patch(id, { status: "returned", returnedAt: Date.parse("2026-12-28T08:00:00.000Z") }));
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item)));
    expect(answer).toMatchObject({ status: 200, body: { ok: true, outcome: "recorded" } });
    expect(await reminderRows(t)).toHaveLength(1);
  });

  it("refuses a returned loan that has no return time", async () => {
    const { t, id, item } = await offered();
    await t.run(async (ctx) => ctx.db.patch(id, { status: "returned" }));
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item)));
    expect(answer).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
  });

  it("refuses a loan whose end date is today or later, whatever n8n says", async () => {
    const { t, world } = await setup();
    const id = await seedLoan(t, world, { status: "approved", endDate: TODAY });
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, reminderBody(id)));
    expect(answer).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
    expect(await reminderRows(t)).toEqual([]);
  });

  it("refuses a pending or declined request", async () => {
    const { t, world } = await setup();
    for (const status of ["pending", "declined"] as const) {
      const id = await seedLoan(t, world, { status, endDate: "2026-12-10" });
      const answer = await readJson(
        await postNow(t, PATHS.remindersWriteback, reminderBody(id, { eventId: `rem_${status}`, idempotencyKey: `k-${status}` })),
      );
      expect(answer, status).toMatchObject({ status: 409, body: refusal("CALLBACK_STATE_CONFLICT") });
    }
    expect(await reminderRows(t)).toEqual([]);
  });

  it("refuses a reminder dated after the server's UTC day", async () => {
    const { t, item } = await offered();
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item, { reminderDateUtc: TOMORROW })));
    expect(answer).toMatchObject({ status: 400, body: refusal("INVALID_PAYLOAD") });
    expect(await reminderOutcomes(t)).toEqual(["reserved"]);
  });

  it("refuses an unknown request", async () => {
    const { t, id } = await offered();
    await t.run(async (ctx) => ctx.db.delete(id));
    const answer = await readJson(
      await postNow(t, PATHS.remindersWriteback, reminderBody(id, { eventId: "rem_gone", idempotencyKey: "gone-1" })),
    );
    expect(answer).toMatchObject({ status: 404, body: refusal("REQUEST_NOT_FOUND") });
    // The loan's reservation row stays; nothing was recorded as an outcome.
    expect(await reminderOutcomes(t)).toEqual(["reserved"]);
  });

  it("accepts a write-back that arrives just after midnight for the day it was offered", async () => {
    const { t, item } = await offered();
    setClock(Date.parse("2026-12-29T00:00:30.000Z"));
    const answer = await readJson(await postNow(t, PATHS.remindersWriteback, writebackFor(item)));
    expect(answer).toMatchObject({ status: 200, body: { ok: true, outcome: "recorded" } });
    const [row] = await reminderRows(t);
    expect(row.reminderDateUtc).toBe(TODAY);
  });
});
