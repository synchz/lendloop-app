// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AUTOMATION_PATHS } from "../../convex/domain/automationContract";
import { canonicalizeJson } from "../../convex/domain/canonicalJson";
import { backoffMs } from "../../convex/domain/dispatch";
import { sha256Hex } from "../../convex/lib/signatures";
import {
  NOON,
  claim,
  complete,
  eventIdOf,
  eventWritebackBody,
  expectWithinTick,
  failureBody,
  failureRows,
  freezeClock,
  makeTest,
  outboxRow,
  outboxRows,
  postSigned,
  readJson,
  receiptRows,
  restoreClock,
  seedEvent,
  type T,
} from "./support";

/*
 * The signed event write-back now changes the outbox row (REQ-030-AC2/AC6,
 * REQ-032-AC1/AC4/AC5, REQ-033-AC1..AC4).
 *
 * Lease rule for the callback: n8n never holds a lease token (the outbound body is
 * the event only), so the callback does not carry one. It is authenticated by its
 * signature and acts on the event named by its event id. It applies to a pending or
 * delivering row whatever the lease says, and clears the lease, so the worker that
 * was in flight is fenced out. It never moves a row out of a terminal state.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const PATH = AUTOMATION_PATHS.eventsWriteback;
const ACCEPTED = { status: 200, body: { ok: true, outcome: "accepted" } };
const CONFLICT = { status: 409, body: { ok: false, code: "CALLBACK_STATE_CONFLICT" } };
const REUSED = { status: 409, body: { ok: false, code: "IDEMPOTENCY_KEY_REUSED" } };

async function answer(response: Promise<Response>) {
  const { status, body } = await readJson(await response);
  return { status, body };
}

const failed = (extra: Record<string, unknown> = {}) => ({ outcome: "failed", errorCode: "HTTP_503", providerRef: undefined, ...extra });
const exhausted = (extra: Record<string, unknown> = {}) => ({ outcome: "exhausted", errorCode: "HTTP_410", providerRef: undefined, ...extra });

const noLease = (row: { leaseOwner?: string; leaseToken?: string; leaseExpiresAt?: number }) => [row.leaseOwner, row.leaseToken, row.leaseExpiresAt];

async function deliveringRow(t: T, attemptCount = 1) {
  return seedEvent(t, { status: "delivering", attemptCount, leaseToken: "held-by-worker", leaseExpiresAt: NOON + 60_000 });
}

describe("a sent callback", () => {
  it("marks a delivering event sent, keeps the provider reference and clears the lease", async () => {
    const t = makeTest();
    await deliveringRow(t);
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1))))).toEqual(ACCEPTED);
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "sent", providerRef: "ref-1", attemptCount: 1 });
    expect(noLease(row)).toEqual([undefined, undefined, undefined]);
  });

  it("marks a pending event sent", async () => {
    const t = makeTest();
    await seedEvent(t);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { providerRef: undefined }));
    expect(await outboxRow(t)).toMatchObject({ status: "sent", attemptCount: 0 });
  });

  it("stores a receipt that says the effect was applied", async () => {
    const t = makeTest();
    await deliveringRow(t);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1)));
    const [receipt] = await receiptRows(t);
    expect(receipt).toMatchObject({ operation: "events.writeback", eventId: eventIdOf(1), outcome: "accepted", effectVersion: 1 });
  });

  it("fences out the worker that was in flight", async () => {
    const t = makeTest();
    await seedEvent(t);
    const { events } = await claim(t);
    const worker = events[0];
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1)));
    expect((await outboxRow(t)).status).toBe("sent");

    // The worker finishes later, with its old token: ignored, and nothing regresses.
    const before = await outboxRows(t);
    expect(await complete(t, worker.outboxId, worker.leaseToken, { kind: "retry", code: "HTTP_503" })).toBe("ignored");
    expect(await complete(t, worker.outboxId, worker.leaseToken, { kind: "permanent", code: "HTTP_400" })).toBe("ignored");
    expect(await outboxRows(t)).toEqual(before);
  });
});

describe("a failed callback records the failure durably", () => {
  it("returns a delivering event to pending with a delayed next attempt and no lease", async () => {
    const t = makeTest();
    await deliveringRow(t, 1);
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), failed())))).toEqual(ACCEPTED);
    const row = await outboxRow(t);
    expect(row).toMatchObject({
      status: "pending",
      attemptCount: 1,
      lastErrorCode: "HTTP_503",
    });
    expectWithinTick(row.nextAttemptAt, NOON + backoffMs(1, eventIdOf(1)));
    expect(row.nextAttemptAt - row.updatedAt).toBe(backoffMs(1, eventIdOf(1)));
    expect(noLease(row)).toEqual([undefined, undefined, undefined]);
  });

  it("exhausts a delivering event that is on its fifth attempt", async () => {
    const t = makeTest();
    await deliveringRow(t, 5);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), failed()));
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
  });

  it("on a pending event records the code and nothing else", async () => {
    const t = makeTest();
    await seedEvent(t);
    const before = await outboxRow(t);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), failed()));
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "pending", attemptCount: 0, lastErrorCode: "HTTP_503", nextAttemptAt: before.nextAttemptAt });
  });

  it("an exhausted callback exhausts the event at once, whatever the count", async () => {
    const t = makeTest();
    await deliveringRow(t, 1);
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), exhausted())))).toEqual(ACCEPTED);
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "exhausted", attemptCount: 1, lastErrorCode: "HTTP_410" });
    expect(noLease(row)).toEqual([undefined, undefined, undefined]);
  });

  it("an exhausted callback works on a pending event too", async () => {
    const t = makeTest();
    await seedEvent(t);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), exhausted()));
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", lastErrorCode: "HTTP_410" });
  });

  it("an exhausted event is never claimed again", async () => {
    const t = makeTest();
    await seedEvent(t);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), exhausted()));
    expect((await claim(t)).events).toEqual([]);
  });
});

describe("REQ-033-AC2/AC3: replay and conflict", () => {
  it("the same command again answers the stored outcome and changes nothing", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const body = eventWritebackBody(eventIdOf(1));
    const first = await answer(postSigned(t, PATH, body));
    const rowsAfterFirst = { outbox: await outboxRows(t), receipts: await receiptRows(t) };
    for (let n = 0; n < 3; n += 1) expect(await answer(postSigned(t, PATH, body))).toEqual(first);
    expect({ outbox: await outboxRows(t), receipts: await receiptRows(t) }).toEqual(rowsAfterFirst);
  });

  it("a replay of a failed command does not count a second failure", async () => {
    const t = makeTest();
    await deliveringRow(t, 1);
    const body = eventWritebackBody(eventIdOf(1), failed());
    await postSigned(t, PATH, body);
    const afterFirst = await outboxRow(t);
    await postSigned(t, PATH, body);
    expect(await outboxRow(t)).toEqual(afterFirst);
  });

  it("the same key with another body is 409 IDEMPOTENCY_KEY_REUSED and changes nothing", async () => {
    const t = makeTest();
    await deliveringRow(t);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1)));
    const before = { outbox: await outboxRows(t), receipts: await receiptRows(t) };
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { providerRef: "ref-2" })))).toEqual(REUSED);
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), failed())))).toEqual(REUSED);
    expect({ outbox: await outboxRows(t), receipts: await receiptRows(t) }).toEqual(before);
  });

  it.each([
    ["sent", failed({ idempotencyKey: "cmd-2" })],
    ["sent", exhausted({ idempotencyKey: "cmd-2" })],
    ["exhausted", { outcome: "sent", idempotencyKey: "cmd-2" }],
    ["exhausted", failed({ idempotencyKey: "cmd-2" })],
  ] as const)("a terminal %s event is not moved by a distinct command (%j): 409 and no receipt", async (status, change) => {
    const t = makeTest();
    await seedEvent(t, { status, lastErrorCode: status === "exhausted" ? "HTTP_400" : undefined });
    const before = await outboxRows(t);
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), change)))).toEqual(CONFLICT);
    expect(await outboxRows(t)).toEqual(before);
    expect(await receiptRows(t)).toEqual([]);
  });

  it("a worker's sent then a callback that says failed is a conflict, and a callback that says sent agrees", async () => {
    const t = makeTest();
    await seedEvent(t);
    const { events } = await claim(t);
    expect(await complete(t, events[0].outboxId, events[0].leaseToken, { kind: "sent" })).toBe("sent");
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), failed())))).toEqual(CONFLICT);
    expect((await outboxRow(t)).status).toBe("sent");
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { idempotencyKey: "cmd-ok" })))).toEqual(ACCEPTED);
  });

  it("a terminal row is never regressed, whatever the command order", async () => {
    const t = makeTest();
    await deliveringRow(t);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), exhausted({ idempotencyKey: "c1" })));
    for (const [n, change] of [{ outcome: "sent" }, failed(), exhausted({ errorCode: "HTTP_500" })].entries()) {
      await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { ...change, idempotencyKey: `c-later-${n}` }));
      expect((await outboxRow(t)).status).toBe("exhausted");
    }
    expect((await outboxRow(t)).lastErrorCode).toBe("HTTP_410");
  });

  it("a sent event may learn its provider reference once, and never loses or changes it", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "sent" });
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { idempotencyKey: "cmd-a", providerRef: "ref-9" }));
    expect((await outboxRow(t)).providerRef).toBe("ref-9");
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { idempotencyKey: "cmd-b", providerRef: "ref-10" }));
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { idempotencyKey: "cmd-c", providerRef: undefined }));
    expect((await outboxRow(t)).providerRef).toBe("ref-9");
    expect((await outboxRow(t)).status).toBe("sent");
  });

  it("an unknown event is 404 and stores nothing", async () => {
    const t = makeTest();
    expect(await answer(postSigned(t, PATH, eventWritebackBody("evt_missing_1")))).toEqual({
      status: 404,
      body: { ok: false, code: "EVENT_NOT_FOUND" },
    });
    expect(await receiptRows(t)).toEqual([]);
  });

  it("simultaneous identical callbacks apply once", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const body = eventWritebackBody(eventIdOf(1), failed());
    const results = await Promise.all([0, 1, 2, 3].map(() => answer(postSigned(t, PATH, body))));
    for (const result of results) expect(result).toEqual(ACCEPTED);
    expect(await receiptRows(t)).toHaveLength(1);
    expect(await outboxRow(t)).toMatchObject({ status: "pending", attemptCount: 1 });
  });
});

describe("REQ-033-AC4: an old receipt cannot stand in for an effect that never happened", () => {
  // A receipt as written before the dispatcher: it recorded "accepted" and nothing else.
  async function legacyReceipt(t: T, body: Record<string, unknown>) {
    const canonical = canonicalizeJson(body);
    if (!canonical.ok) throw new Error("expected a canonical body");
    await t.run(async (ctx) =>
      ctx.db.insert("automationReceipts", {
        operation: "events.writeback",
        idempotencyKey: String(body.idempotencyKey),
        eventId: String(body.eventId),
        canonicalPayloadHash: await sha256Hex(canonical.value),
        responseStatus: 200,
        outcome: "accepted",
        createdAt: NOON - 3_600_000,
      }),
    );
  }

  it("the same command is applied now, and the receipt is brought up to date", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const body = eventWritebackBody(eventIdOf(1));
    await legacyReceipt(t, body);
    expect((await receiptRows(t))[0].effectVersion).toBeUndefined();

    expect(await answer(postSigned(t, PATH, body))).toEqual(ACCEPTED);
    expect(await outboxRow(t)).toMatchObject({ status: "sent", providerRef: "ref-1" });
    const receipts = await receiptRows(t);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ effectVersion: 1, outcome: "accepted" });
    // Not a second receipt, and the original time stays.
    expect(receipts[0].createdAt).toBe(NOON - 3_600_000);
  });

  it("a failed command from an old receipt is applied too", async () => {
    const t = makeTest();
    await deliveringRow(t, 1);
    const body = eventWritebackBody(eventIdOf(1), failed());
    await legacyReceipt(t, body);
    await postSigned(t, PATH, body);
    expect(await outboxRow(t)).toMatchObject({ status: "pending", lastErrorCode: "HTTP_503" });
  });

  it("once brought up to date, a replay changes nothing more", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const body = eventWritebackBody(eventIdOf(1));
    await legacyReceipt(t, body);
    await postSigned(t, PATH, body);
    const settled = { outbox: await outboxRows(t), receipts: await receiptRows(t) };
    expect(await answer(postSigned(t, PATH, body))).toEqual(ACCEPTED);
    expect({ outbox: await outboxRows(t), receipts: await receiptRows(t) }).toEqual(settled);
  });

  it("an old receipt whose command now conflicts with the row is a conflict, not a stored success", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "exhausted", lastErrorCode: "HTTP_400" });
    const body = eventWritebackBody(eventIdOf(1));
    await legacyReceipt(t, body);
    const rowsBefore = await outboxRows(t);

    expect(await answer(postSigned(t, PATH, body))).toEqual(CONFLICT);
    expect(await outboxRows(t)).toEqual(rowsBefore);
    expect((await receiptRows(t))[0].effectVersion).toBeUndefined();
  });

  it("an old receipt with a changed body is still IDEMPOTENCY_KEY_REUSED", async () => {
    const t = makeTest();
    await deliveringRow(t);
    await legacyReceipt(t, eventWritebackBody(eventIdOf(1)));
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { providerRef: "ref-2" })))).toEqual(REUSED);
    expect((await outboxRow(t)).status).toBe("delivering");
  });

  it("a receipt of another operation is not touched or re-applied", async () => {
    const t = makeTest();
    const body = failureBody({ eventId: eventIdOf(1) });
    await postSigned(t, AUTOMATION_PATHS.failures, body);
    await postSigned(t, AUTOMATION_PATHS.failures, body);
    expect(await failureRows(t)).toHaveLength(1);
    expect((await receiptRows(t))[0].effectVersion).toBeUndefined();
  });
});

describe("REQ-032-AC1/AC2: workflow failure reports are linked to the event id", () => {
  const report = (extra: Record<string, unknown> = {}) =>
    failureBody({
      eventId: eventIdOf(1),
      idempotencyKey: "fail:1",
      failureClass: "permanent",
      errorCode: "WORKFLOW_ERROR",
      workflowId: "wf_notify",
      executionId: "exec-77",
      correlationId: "corr-5",
      ...extra,
    });

  it("stores ids, class, a stable code and a time for the event, and leaves the row alone", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "sent" });
    const before = await outboxRows(t);
    expect(await answer(postSigned(t, AUTOMATION_PATHS.failures, report()))).toEqual({ status: 200, body: { ok: true, outcome: "recorded" } });
    const [row] = await failureRows(t);
    expect(row).toMatchObject({
      eventId: eventIdOf(1),
      failureClass: "permanent",
      errorCode: "WORKFLOW_ERROR",
      workflowId: "wf_notify",
      executionId: "exec-77",
      correlationId: "corr-5",
    });
    expect(row.receivedAt).toBeGreaterThanOrEqual(NOON);
    expect(await outboxRows(t)).toEqual(before);
  });

  it("a report for an event the outbox does not know is still kept: nothing is silently dropped", async () => {
    const t = makeTest();
    expect(await answer(postSigned(t, AUTOMATION_PATHS.failures, report({ eventId: "evt_unknown_1" })))).toEqual({
      status: 200,
      body: { ok: true, outcome: "recorded" },
    });
    expect(await failureRows(t)).toHaveLength(1);
  });

  it("a report holds no message, payload or secret field", async () => {
    const t = makeTest();
    await postSigned(t, AUTOMATION_PATHS.failures, report());
    const [row] = await failureRows(t);
    expect(Object.keys(row).sort()).toEqual([
      "_creationTime",
      "_id",
      "correlationId",
      "errorCode",
      "eventId",
      "executionId",
      "failureClass",
      "receivedAt",
      "workflowId",
    ]);
  });
});
