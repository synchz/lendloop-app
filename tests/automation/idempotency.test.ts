// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sha256Hex } from "../../convex/lib/signatures";
import { canonicalizeJson } from "../../convex/domain/canonicalJson";
import {
  NOON,
  NOON_SECONDS,
  PATHS,
  TODAY,
  WINDOW_MS,
  eventWritebackBody,
  failureBody,
  freezeClock,
  makeTest,
  outbox,
  postSigned,
  readJson,
  reminderBody,
  restoreClock,
  seedOutbox,
  seedRequest,
  seedWorld,
  writtenRows,
  type T,
} from "./support";

/*
 * Durable receipts, replay and conflict semantics (REQ-033-AC1..AC4,
 * REQ-025-AC3). One receipt per (operation, idempotency key); the same key with
 * the same canonical body replays the stored outcome; the same key with another
 * body, and a distinct command that conflicts with recorded state, are 409.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const OK_RECORDED = { ok: true, outcome: "recorded" };
const OK_ACCEPTED = { ok: true, outcome: "accepted" };
const REUSED = { ok: false, code: "IDEMPOTENCY_KEY_REUSED" };
const CONFLICT = { ok: false, code: "CALLBACK_STATE_CONFLICT" };

async function answer(response: Promise<Response>) {
  const { status, body } = await readJson(await response);
  return { status, body };
}

async function overdueLoan(t: T, endDate = "2026-12-20") {
  const world = await seedWorld(t);
  const requestId = await seedRequest(t, world, { status: "approved", startDate: "2026-12-15", endDate });
  return { world, requestId };
}

describe("REQ-033-AC1: one durable receipt per operation and key", () => {
  it("the first valid command is applied once and a receipt is stored", async () => {
    const t = makeTest();
    const body = failureBody();
    expect(await answer(postSigned(t, PATHS.failures, body))).toEqual({ status: 200, body: OK_RECORDED });

    const rows = await writtenRows(t);
    expect(rows.failures).toHaveLength(1);
    expect(rows.receipts).toHaveLength(1);
    const canonical = canonicalizeJson(body);
    if (!canonical.ok) throw new Error("expected a canonical body");
    expect(rows.receipts[0]).toMatchObject({
      operation: "failures",
      idempotencyKey: "fail:evt_example_1:1",
      eventId: "evt_example_1",
      canonicalPayloadHash: await sha256Hex(canonical.value),
      responseStatus: 200,
      outcome: "recorded",
    });
    expect(rows.receipts[0].canonicalPayloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows.receipts[0].createdAt).toBeGreaterThanOrEqual(NOON);
    expect(rows.receipts[0].createdAt).toBeLessThanOrEqual(NOON + WINDOW_MS);
  });

  it("a receipt holds no body, secret, header or personal data", async () => {
    const t = makeTest();
    await postSigned(t, PATHS.failures, failureBody({ workflowId: "wf_01", correlationId: "corr-9" }));
    const [receipt] = (await writtenRows(t)).receipts;
    expect(Object.keys(receipt).sort()).toEqual([
      "_creationTime",
      "_id",
      "canonicalPayloadHash",
      "createdAt",
      "eventId",
      "idempotencyKey",
      "operation",
      "outcome",
      "responseStatus",
    ]);
  });

  it("every write operation stores its own receipt", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t);
    await seedOutbox(t, "evt_known_1", "pending");
    await postSigned(t, PATHS.failures, failureBody());
    await postSigned(t, PATHS.remindersWriteback, reminderBody(requestId));
    await postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1"));
    const receipts = (await writtenRows(t)).receipts;
    expect(receipts.map((row) => row.operation).sort()).toEqual(["events.writeback", "failures", "reminders.writeback"]);
  });

  it("the same key under another operation is a separate command", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "pending");
    const sharedKey = "shared-key-1";
    expect(
      await answer(postSigned(t, PATHS.failures, failureBody({ idempotencyKey: sharedKey, eventId: "evt_known_1" }))),
    ).toEqual({ status: 200, body: OK_RECORDED });
    expect(
      await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { idempotencyKey: sharedKey }))),
    ).toEqual({ status: 200, body: OK_ACCEPTED });
    expect((await writtenRows(t)).receipts).toHaveLength(2);
  });

  it("a distinct key with the same content is a new command", async () => {
    const t = makeTest();
    await postSigned(t, PATHS.failures, failureBody());
    await postSigned(t, PATHS.failures, failureBody({ idempotencyKey: "fail:evt_example_1:2" }));
    const rows = await writtenRows(t);
    expect(rows.failures).toHaveLength(2);
    expect(rows.receipts).toHaveLength(2);
  });
});

describe("REQ-033-AC2/AC4: a repeated identical write-back returns the prior outcome", () => {
  it("replays 200 with the stored outcome and does not repeat the side effect", async () => {
    const t = makeTest();
    const first = await answer(postSigned(t, PATHS.failures, failureBody()));
    const rowsAfterFirst = await writtenRows(t);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await answer(postSigned(t, PATHS.failures, failureBody()))).toEqual(first);
    }
    expect(await writtenRows(t)).toEqual(rowsAfterFirst);
  });

  it("a retry after a timeout is safe: a fresh signature and timestamp for the same body replay", async () => {
    const t = makeTest();
    await postSigned(t, PATHS.failures, failureBody(), { timestampSeconds: NOON_SECONDS - 120 });
    const retry = await answer(postSigned(t, PATHS.failures, failureBody(), { timestampSeconds: NOON_SECONDS + 30 }));
    expect(retry).toEqual({ status: 200, body: OK_RECORDED });
    const rows = await writtenRows(t);
    expect(rows.failures).toHaveLength(1);
    expect(rows.receipts).toHaveLength(1);
  });

  it("simultaneous deliveries of one command apply it once", async () => {
    const t = makeTest();
    const results = await Promise.all(
      [0, 1, 2, 3].map(() => answer(postSigned(t, PATHS.failures, failureBody()))),
    );
    for (const result of results) expect(result).toEqual({ status: 200, body: OK_RECORDED });
    const rows = await writtenRows(t);
    expect(rows.failures).toHaveLength(1);
    expect(rows.receipts).toHaveLength(1);
  });

  it("replays a reminder write-back and keeps one reminder row", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t);
    const body = reminderBody(requestId);
    const first = await answer(postSigned(t, PATHS.remindersWriteback, body));
    const second = await answer(postSigned(t, PATHS.remindersWriteback, body));
    expect(first).toEqual({ status: 200, body: OK_RECORDED });
    expect(second).toEqual(first);
    expect((await writtenRows(t)).reminders).toHaveLength(1);
  });

  it("replays an event write-back with the stored outcome", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "pending");
    const first = await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1")));
    const second = await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1")));
    expect(first).toEqual({ status: 200, body: OK_ACCEPTED });
    expect(second).toEqual(first);
    expect((await writtenRows(t)).receipts).toHaveLength(1);
  });

  it("a replay is answered from the receipt even after the recorded state has moved on", async () => {
    const t = makeTest();
    const row = await seedOutbox(t, "evt_known_1", "pending");
    const first = await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined })));
    expect(first.status).toBe(200);
    await t.run(async (ctx) => ctx.db.patch(row, { status: "sent" }));
    // The same command again: replayed, not re-evaluated against the sent state.
    const again = await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined })));
    expect(again).toEqual(first);
  });
});

describe("REQ-033-AC3: conflicting reuse of a key is rejected", () => {
  it("the same key with a different body is 409 IDEMPOTENCY_KEY_REUSED and changes nothing", async () => {
    const t = makeTest();
    await postSigned(t, PATHS.failures, failureBody());
    const before = await writtenRows(t);
    const reused = await answer(postSigned(t, PATHS.failures, failureBody({ errorCode: "OTHER_CODE" })));
    expect(reused).toEqual({ status: 409, body: REUSED });
    expect(await writtenRows(t)).toEqual(before);
  });

  it.each([
    ["a different failure class", { failureClass: "permanent" }],
    ["an added optional field", { workflowId: "wf_01" }],
    ["a different event id", { eventId: "evt_example_2" }],
  ])("is refused for %s", async (_name, change) => {
    const t = makeTest();
    await postSigned(t, PATHS.failures, failureBody());
    const before = await writtenRows(t);
    expect(await answer(postSigned(t, PATHS.failures, failureBody(change)))).toEqual({ status: 409, body: REUSED });
    expect(await writtenRows(t)).toEqual(before);
  });

  it("is refused for a reminder whose outcome changed under the same key", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t);
    await postSigned(t, PATHS.remindersWriteback, reminderBody(requestId));
    const changed = reminderBody(requestId, { outcome: "failed", errorCode: "PROVIDER_TIMEOUT", providerRef: undefined });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, changed))).toEqual({ status: 409, body: REUSED });
    const rows = await writtenRows(t);
    expect(rows.reminders).toHaveLength(1);
    expect(rows.reminders[0]).toMatchObject({ outcome: "sent" });
  });

  it("is refused for an event write-back whose outcome changed under the same key", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "pending");
    await postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1"));
    const changed = eventWritebackBody("evt_known_1", { outcome: "exhausted", errorCode: "HTTP_503", providerRef: undefined });
    expect(await answer(postSigned(t, PATHS.eventsWriteback, changed))).toEqual({ status: 409, body: REUSED });
  });

  it("the original command still replays after a refused reuse", async () => {
    const t = makeTest();
    const first = await answer(postSigned(t, PATHS.failures, failureBody()));
    await postSigned(t, PATHS.failures, failureBody({ errorCode: "OTHER_CODE" }));
    expect(await answer(postSigned(t, PATHS.failures, failureBody()))).toEqual(first);
  });
});

describe("REQ-033: a distinct command that conflicts with recorded state is 409 CALLBACK_STATE_CONFLICT", () => {
  const failed = { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined };
  const exhausted = { outcome: "exhausted", errorCode: "HTTP_503", providerRef: undefined };

  it.each([
    ["sent", failed],
    ["sent", exhausted],
    ["exhausted", { outcome: "sent" }],
    ["exhausted", failed],
  ] as const)("an event that is %s cannot be moved by a new command (%j)", async (status, change) => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", status);
    const before = await outbox(t);
    const result = await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { ...change, idempotencyKey: "cmd-2" })));
    expect(result).toEqual({ status: 409, body: CONFLICT });
    expect(await outbox(t)).toEqual(before);
    // The refusal is not stored, so the same command is evaluated again.
    expect((await writtenRows(t)).receipts).toEqual([]);
    expect(await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { ...change, idempotencyKey: "cmd-2" })))).toEqual({
      status: 409,
      body: CONFLICT,
    });
  });

  it.each([
    ["sent", { outcome: "sent" }],
    ["exhausted", exhausted],
  ] as const)("a distinct command that agrees with the %s state is accepted", async (status, change) => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", status);
    expect(await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { ...change, idempotencyKey: "cmd-3" })))).toEqual({
      status: 200,
      body: OK_ACCEPTED,
    });
  });

  // Changed on purpose by TASK-DISPATCH: a command now has an effect, so the first
  // outcome moves the event (sent and exhausted are terminal). Each outcome is
  // therefore sent to its own event instead of one after another to the same one.
  it.each(["pending", "delivering"] as const)("an event that is %s accepts any outcome", async (status) => {
    const t = makeTest();
    for (const [n, change] of [{ outcome: "sent" }, failed, exhausted].entries()) {
      const eventId = `evt_known_${n}`;
      await seedOutbox(t, eventId, status);
      const result = await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody(eventId, { ...change, idempotencyKey: `cmd-${n}` })));
      expect(result.status).toBe(200);
    }
  });

  it("an unknown event is 404 EVENT_NOT_FOUND and stores nothing", async () => {
    const t = makeTest();
    expect(await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_missing_1")))).toEqual({
      status: 404,
      body: { ok: false, code: "EVENT_NOT_FOUND" },
    });
    expect((await writtenRows(t)).receipts).toEqual([]);
  });

  it("a second reminder for the same loan and day is a conflict, and another day is allowed", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t);
    await postSigned(t, PATHS.remindersWriteback, reminderBody(requestId));
    const second = reminderBody(requestId, { idempotencyKey: "reminder:second-attempt", eventId: `rem_${requestId}_second` });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, second))).toEqual({ status: 409, body: CONFLICT });
    expect((await writtenRows(t)).reminders).toHaveLength(1);

    const yesterday = reminderBody(requestId, {
      reminderDateUtc: "2026-12-27",
      idempotencyKey: `reminder:${requestId}:2026-12-27`,
      eventId: `rem_${requestId}_20261227`,
    });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, yesterday))).toEqual({ status: 200, body: OK_RECORDED });
    expect((await writtenRows(t)).reminders).toHaveLength(2);
  });
});

describe("REQ-033 / project rule: overdue status is derived by the server, never taken from n8n", () => {
  it("refuses a reminder for a loan that is not overdue on that date", async () => {
    const t = makeTest();
    // Ends today: not overdue until tomorrow.
    const { requestId } = await overdueLoan(t, TODAY);
    expect(await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(requestId)))).toEqual({
      status: 409,
      body: CONFLICT,
    });
    expect(await writtenRows(t)).toEqual({ receipts: [], reminders: [], failures: [], outbox: [] });
  });

  it.each(["pending", "declined"] as const)("refuses a reminder for a %s request", async (status) => {
    const t = makeTest();
    const world = await seedWorld(t);
    const requestId = await seedRequest(t, world, { status, startDate: "2026-12-15", endDate: "2026-12-20" });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(requestId)))).toEqual({
      status: 409,
      body: CONFLICT,
    });
  });

  it("accepts a reminder for a loan that has been returned since (returned on the reminder day)", async () => {
    const t = makeTest();
    const world = await seedWorld(t);
    const requestId = await seedRequest(t, world, {
      status: "returned",
      startDate: "2026-12-15",
      endDate: "2026-12-20",
      returnedAt: Date.parse("2026-12-28T08:00:00.000Z"),
    });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(requestId)))).toEqual({
      status: 200,
      body: OK_RECORDED,
    });
    expect((await writtenRows(t)).reminders).toHaveLength(1);
  });

  it("accepts a reminder for a loan returned after the reminder day", async () => {
    const t = makeTest();
    const world = await seedWorld(t);
    // The reminder is for 2026-12-27; the loan came back on 2026-12-28.
    const requestId = await seedRequest(t, world, {
      status: "returned",
      startDate: "2026-12-15",
      endDate: "2026-12-20",
      returnedAt: Date.parse("2026-12-28T00:00:00.000Z"),
    });
    const body = reminderBody(requestId, {
      reminderDateUtc: "2026-12-27",
      idempotencyKey: `reminder:${requestId}:2026-12-27`,
      eventId: `rem_${requestId}_20261227`,
    });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, body))).toEqual({ status: 200, body: OK_RECORDED });
  });

  // A returned loan is only owed a reminder if it was still out on the reminder day.
  it.each([
    ["returned before its end date", Date.parse("2026-12-18T10:00:00.000Z")],
    ["returned after its end date but before the reminder day", Date.parse("2026-12-27T23:59:59.999Z")],
    ["returned the day after its end date", Date.parse("2026-12-21T00:00:00.000Z")],
  ])("refuses a reminder for a loan %s", async (_name, returnedAt) => {
    const t = makeTest();
    const world = await seedWorld(t);
    const requestId = await seedRequest(t, world, { status: "returned", startDate: "2026-12-15", endDate: "2026-12-20", returnedAt });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(requestId)))).toEqual({
      status: 409,
      body: CONFLICT,
    });
    expect(await writtenRows(t)).toEqual({ receipts: [], reminders: [], failures: [], outbox: [] });
  });

  it("refuses a reminder for a returned row that has no returnedAt", async () => {
    const t = makeTest();
    const world = await seedWorld(t);
    const requestId = await seedRequest(t, world, { status: "returned", startDate: "2026-12-15", endDate: "2026-12-20" });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(requestId)))).toEqual({
      status: 409,
      body: CONFLICT,
    });
    expect(await writtenRows(t)).toEqual({ receipts: [], reminders: [], failures: [], outbox: [] });
  });

  it("uses the stored returnedAt, not the update time, and ignores returnedAt on an approved loan", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t);
    // updatedAt is NOON on the reminder day, so a rule that read it would accept.
    await t.run(async (ctx) => ctx.db.patch(requestId, { status: "returned", returnedAt: Date.parse("2026-12-21T00:00:00.000Z") }));
    expect((await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(requestId)))).status).toBe(409);

    const approved = await overdueLoan(t);
    await t.run(async (ctx) => ctx.db.patch(approved.requestId, { returnedAt: Date.parse("2026-12-18T00:00:00.000Z") }));
    expect((await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(approved.requestId)))).status).toBe(200);
  });

  it("refuses a reminder dated after the server's today", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t);
    const tomorrow = reminderBody(requestId, { reminderDateUtc: "2026-12-29", idempotencyKey: "reminder:tomorrow" });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, tomorrow))).toEqual({
      status: 400,
      body: { ok: false, code: "INVALID_PAYLOAD" },
    });
  });

  it("answers REQUEST_NOT_FOUND for a request that does not exist or belongs to another table", async () => {
    const t = makeTest();
    const { world, requestId } = await overdueLoan(t);
    await t.run(async (ctx) => ctx.db.delete(requestId));
    const notFound = { status: 404, body: { ok: false, code: "REQUEST_NOT_FOUND" } };
    expect(await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(requestId)))).toEqual(notFound);
    const toolId = String(world.toolId);
    expect(
      await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(toolId, { idempotencyKey: "reminder:tool-id" }))),
    ).toEqual(notFound);
    expect((await writtenRows(t)).receipts).toEqual([]);
  });
});

describe("REQ-023-AC1: the internal functions validate their own arguments", () => {
  const hash = "a".repeat(64);
  const payload = failureBody();

  it("are not callable with an unknown key, an unknown operation or a payload of another shape", async () => {
    const t = makeTest();
    const calls = [
      { canonicalPayloadHash: hash, command: { operation: "failures", payload: { ...payload, extra: 1 } } },
      { canonicalPayloadHash: hash, command: { operation: "failures", payload: { ...payload, failureClass: "fatal" } } },
      { canonicalPayloadHash: hash, command: { operation: "admin.grant", payload } },
      { canonicalPayloadHash: hash, command: { operation: "events.writeback", payload } },
      { canonicalPayloadHash: hash, command: { operation: "failures", payload }, extra: true },
      { canonicalPayloadHash: hash },
    ];
    for (const args of calls) {
      await expect(t.mutation(anyApi.automation.applyCommand, args as never)).rejects.toThrow();
    }
    expect(await writtenRows(t)).toEqual({ receipts: [], reminders: [], failures: [], outbox: [] });
  });

  it("re-check lengths and character sets that the validators do not", async () => {
    const t = makeTest();
    const long = { ...payload, errorCode: `E${"X".repeat(64)}` };
    const spaced = { ...payload, idempotencyKey: "has space" };
    for (const bad of [long, spaced]) {
      expect(await t.mutation(anyApi.automation.applyCommand, { canonicalPayloadHash: hash, command: { operation: "failures", payload: bad } } as never)).toEqual({
        ok: false,
        code: "INVALID_PAYLOAD",
      });
    }
    for (const badHash of ["short", "A".repeat(64), `${"a".repeat(63)}g`]) {
      expect(await t.mutation(anyApi.automation.applyCommand, { canonicalPayloadHash: badHash, command: { operation: "failures", payload } } as never)).toEqual({
        ok: false,
        code: "INVALID_PAYLOAD",
      });
    }
    expect(await writtenRows(t)).toEqual({ receipts: [], reminders: [], failures: [], outbox: [] });
  });
});
