// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTOMATION_HEADER_NAMES, AUTOMATION_PATHS } from "../../convex/domain/automationContract";
import { canonicalizeJson } from "../../convex/domain/canonicalJson";
import { backoffMs } from "../../convex/domain/dispatch";
import { sha256Hex, signAutomationRequest } from "../../convex/lib/signatures";
import {
  NOON,
  NOON_SECONDS,
  SECRET,
  claim,
  complete,
  dispatch,
  eventIdOf,
  eventWritebackBody,
  failureBody,
  failureRows,
  freezeClock,
  installMockN8n,
  makeTest,
  outboxRow,
  outboxRows,
  postSigned,
  readJson,
  receiptRows,
  respond,
  restoreClock,
  seedEvent,
  setNow,
  type T,
} from "./support";

/*
 * Edge cases for the signed write-back and failure endpoints as they act on the
 * outbox (REQ-030-AC2/AC6, REQ-032-AC1/AC2/AC4, REQ-033-AC1..AC4).
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const PATH = AUTOMATION_PATHS.eventsWriteback;
const FAILURES = AUTOMATION_PATHS.failures;
const ACCEPTED = { status: 200, body: { ok: true, outcome: "accepted" } };

async function answer(response: Promise<Response>) {
  const { status, body } = await readJson(await response);
  return { status, body };
}

const refusal = (status: number, code: string) => ({ status, body: { ok: false, code } });

const noLease = (row: { leaseOwner?: string; leaseToken?: string; leaseExpiresAt?: number }) => [row.leaseOwner, row.leaseToken, row.leaseExpiresAt];

async function deliveringRow(t: T, attemptCount = 1) {
  return seedEvent(t, { status: "delivering", attemptCount, leaseToken: "held-by-worker", leaseExpiresAt: NOON + 60_000 });
}

async function snapshot(t: T) {
  return { outbox: await outboxRows(t), receipts: await receiptRows(t), failures: await failureRows(t) };
}

// A request signed for `signedPath` and sent to `path`.
async function postSignedFor(t: T, path: string, signedPath: string, body: Record<string, unknown>): Promise<Response> {
  const signed = await signAutomationRequest({
    secret: SECRET,
    timestampSeconds: NOON_SECONDS,
    eventId: String(body.eventId),
    method: "POST",
    path: signedPath,
    body,
  });
  if (!signed.ok) throw new Error(`could not sign: ${signed.code}`);
  return t.fetch(path, { method: "POST", headers: signed.value.headers, body: signed.value.body });
}

// A request that is validly signed for the event id in its header, while the
// body names a different event id. signAutomationRequest refuses to sign such a
// pair, so the signature is computed here, independently, with Web Crypto over
// "v1\n<timestamp>\n<header event id>\nPOST\n<path>\n<canonical body>". The
// signature check passes and only the event id comparison can refuse it.
async function postWithForgedEventHeader(t: T, path: string, body: Record<string, unknown>, headerEventId: string): Promise<Response> {
  const canonical = canonicalizeJson(body);
  if (!canonical.ok) throw new Error("expected a canonical body");
  const timestamp = String(NOON_SECONDS);
  const message = ["v1", timestamp, headerEventId, "POST", path, canonical.value].join("\n");
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
  const hex = Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const headers = {
    [AUTOMATION_HEADER_NAMES.contentType]: "application/json",
    [AUTOMATION_HEADER_NAMES.timestamp]: timestamp,
    [AUTOMATION_HEADER_NAMES.eventId]: headerEventId,
    [AUTOMATION_HEADER_NAMES.signature]: `v1=${hex}`,
  };
  return t.fetch(path, { method: "POST", headers, body: canonical.value });
}

describe("REQ-033-AC2: a request that fails verification changes nothing, whatever it asks for", () => {
  const commands: Array<[string, Record<string, unknown>]> = [
    ["sent", {}],
    ["exhausted", { outcome: "exhausted", errorCode: "HTTP_410", providerRef: undefined }],
    ["failed", { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined }],
  ];

  it.each(commands)("a %s command with a bad signature, stale time or wrong route leaves the row, receipts and failures alone", async (_name, extra) => {
    const t = makeTest();
    await deliveringRow(t);
    const body = eventWritebackBody(eventIdOf(1), extra);
    const before = await snapshot(t);

    expect(await answer(postSigned(t, PATH, body, { secret: `${SECRET}x` }))).toEqual(refusal(401, "INVALID_SIGNATURE"));
    expect(await answer(postSigned(t, PATH, body, { timestampSeconds: NOON_SECONDS - 301 }))).toEqual(refusal(401, "STALE_TIMESTAMP"));
    expect(await answer(postSigned(t, PATH, body, { timestampSeconds: NOON_SECONDS + 301 }))).toEqual(refusal(401, "STALE_TIMESTAMP"));
    expect(await answer(postSignedFor(t, PATH, FAILURES, body))).toEqual(refusal(401, "INVALID_SIGNATURE"));
    expect(await answer(postWithForgedEventHeader(t, PATH, body, eventIdOf(2)))).toEqual(refusal(400, "EVENT_ID_MISMATCH"));
    expect(await snapshot(t)).toEqual(before);
  });

  it("after the refusals the same command, correctly signed, is still applied once", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const body = eventWritebackBody(eventIdOf(1));
    await postSigned(t, PATH, body, { secret: `${SECRET}x` });
    expect(await answer(postSigned(t, PATH, body))).toEqual(ACCEPTED);
    expect(await outboxRow(t)).toMatchObject({ status: "sent", providerRef: "ref-1" });
    expect(await receiptRows(t)).toHaveLength(1);
  });

  it("with no secret configured nothing is applied", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const before = await snapshot(t);
    vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", "");
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1))))).toEqual(refusal(503, "AUTOMATION_NOT_CONFIGURED"));
    expect(await snapshot(t)).toEqual(before);
  });
});

describe("REQ-033-AC3: the command must fit the contract before it touches the row", () => {
  const bad: Array<[string, Record<string, unknown>]> = [
    ["an error code with lower case text", { outcome: "failed", errorCode: "connect ECONNREFUSED 10.0.0.1", providerRef: undefined }],
    ["an error code of 65 characters", { outcome: "failed", errorCode: `E${"X".repeat(64)}`, providerRef: undefined }],
    ["a failed outcome with no error code", { outcome: "failed", errorCode: undefined, providerRef: undefined }],
    ["an exhausted outcome with no error code", { outcome: "exhausted", errorCode: undefined, providerRef: undefined }],
    ["a failed outcome that carries a provider reference", { outcome: "failed", errorCode: "HTTP_503" }],
    ["a sent outcome that carries an error code", { errorCode: "HTTP_503" }],
    ["an outcome that is not in the contract", { outcome: "delivering" }],
    ["a field the contract does not have", { leaseToken: "x" }],
    ["a role or flag field", { role: "admin" }],
    ["a provider reference with a space", { providerRef: "ref 1" }],
  ];

  it.each(bad)("%s is refused as INVALID_PAYLOAD and nothing is stored", async (_name, overrides) => {
    const t = makeTest();
    await deliveringRow(t);
    const before = await snapshot(t);
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), overrides)))).toEqual(refusal(400, "INVALID_PAYLOAD"));
    expect(await snapshot(t)).toEqual(before);
  });

  it("another schema version is refused as UNSUPPORTED_VERSION and nothing is stored", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const before = await snapshot(t);
    const result = await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { schemaVersion: 2 })));
    expect(result).toEqual(refusal(400, "UNSUPPORTED_VERSION"));
    expect(await snapshot(t)).toEqual(before);
  });
});

describe("REQ-033-AC1/AC4: the callback and a worker in flight", () => {
  it("a failed callback fences the worker out, and the next claim holds a fresh lease and a counted attempt", async () => {
    const t = makeTest();
    await seedEvent(t);
    const worker = (await claim(t)).events[0];
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined }));
    const afterCallback = await outboxRow(t);
    expect(afterCallback).toMatchObject({ status: "pending", attemptCount: 1, lastErrorCode: "HTTP_503" });

    setNow(afterCallback.nextAttemptAt);
    const next = (await claim(t)).events[0];
    expect(next).toMatchObject({ eventId: eventIdOf(1), attemptCount: 2 });
    expect(next.leaseToken).not.toBe(worker.leaseToken);
  });

  it("a replay of a failed callback after the row was claimed again does not disturb the new lease", async () => {
    const t = makeTest();
    await deliveringRow(t, 1);
    const body = eventWritebackBody(eventIdOf(1), { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined });
    await postSigned(t, PATH, body);
    setNow((await outboxRow(t)).nextAttemptAt);
    const next = (await claim(t)).events[0];
    const before = await snapshot(t);

    expect(await answer(postSigned(t, PATH, body))).toEqual(ACCEPTED);
    expect(await snapshot(t)).toEqual(before);
    expect(await outboxRow(t)).toMatchObject({ status: "delivering", attemptCount: 2, leaseToken: next.leaseToken });
  });

  it("each failed callback on the fourth attempt waits the fourth backoff step, and the fifth exhausts", async () => {
    const t = makeTest();
    await deliveringRow(t, 4);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined }));
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "pending", attemptCount: 4 });
    expect(row.nextAttemptAt - row.updatedAt).toBe(backoffMs(4, eventIdOf(1)));

    const t5 = makeTest();
    await deliveringRow(t5, 5);
    await postSigned(t5, PATH, eventWritebackBody(eventIdOf(1), { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined }));
    expect(await outboxRow(t5)).toMatchObject({ status: "exhausted", attemptCount: 5 });
  });

  it("a callback is applied to a delivering row whose lease has already expired, and nothing is claimed afterwards", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "delivering", attemptCount: 1, leaseToken: "crashed", leaseExpiresAt: NOON - 1 });
    expect(await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1))))).toEqual(ACCEPTED);
    expect(await outboxRow(t)).toMatchObject({ status: "sent", attemptCount: 1 });
    expect((await claim(t)).events).toEqual([]);
  });

  it("a callback that says sent stops a later dispatch from sending the event again", async () => {
    const t = makeTest();
    await seedEvent(t);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1)));
    const calls = installMockN8n(respond(200));
    setNow(NOON + 24 * 3_600_000);
    expect(await dispatch(t)).toMatchObject({ claimed: 0 });
    expect(calls).toEqual([]);
  });

  it("an exhausted callback keeps the code the workflow reported", async () => {
    const t = makeTest();
    await deliveringRow(t);
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { outcome: "exhausted", errorCode: "WORKFLOW_GAVE_UP", providerRef: undefined }));
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", lastErrorCode: "WORKFLOW_GAVE_UP" });
  });
});

/*
 * Pins the behaviour Decision 0014 keeps for now: the callback body has no lease
 * token or attempt number, so it is not bound to a delivery attempt. A late,
 * different failed or exhausted callback about attempt 1 acts on attempt 2 while it
 * is in flight, and the worker of attempt 2 is fenced out. Binding the callback to
 * an attempt needs a contract change and is an open owner decision (TASK-QUALITY).
 * If that decision is made, these two tests are the ones to change.
 */
describe("the callback is not bound to a delivery attempt (Decision 0014, open owner decision)", () => {
  async function secondAttemptInFlight(t: T) {
    await seedEvent(t);
    await claim(t);
    // A first failed callback (key K1) ends attempt 1 and schedules attempt 2.
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { idempotencyKey: "cb-k1", outcome: "failed", errorCode: "HTTP_503", providerRef: undefined }));
    setNow((await outboxRow(t)).nextAttemptAt);
    const worker = (await claim(t)).events[0];
    expect(worker).toMatchObject({ eventId: eventIdOf(1), attemptCount: 2 });
    expect(await outboxRow(t)).toMatchObject({ status: "delivering", attemptCount: 2, leaseToken: worker.leaseToken });
    return worker;
  }

  it("a late, different failed callback ends the attempt in flight and fences its worker out", async () => {
    const t = makeTest();
    const worker = await secondAttemptInFlight(t);

    // A different command (key K2) about attempt 1 arrives while attempt 2 is delivering.
    expect(
      await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { idempotencyKey: "cb-k2", outcome: "failed", errorCode: "HTTP_502", providerRef: undefined }))),
    ).toEqual(ACCEPTED);
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "pending", attemptCount: 2, lastErrorCode: "HTTP_502" });
    expect(noLease(row)).toEqual([undefined, undefined, undefined]);
    expect(row.nextAttemptAt - row.updatedAt).toBe(backoffMs(2, eventIdOf(1)));

    // Attempt 2's worker reports that n8n answered 2xx. The lease is gone, so it is ignored.
    expect(await complete(t, worker.outboxId, worker.leaseToken, { kind: "sent" })).toBe("ignored");
    expect(await outboxRow(t)).toMatchObject({ status: "pending", attemptCount: 2, lastErrorCode: "HTTP_502" });
  });

  it("a late, different exhausted callback exhausts the event while attempt 2 is in flight", async () => {
    const t = makeTest();
    const worker = await secondAttemptInFlight(t);

    expect(
      await answer(postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { idempotencyKey: "cb-k2", outcome: "exhausted", errorCode: "HTTP_410", providerRef: undefined }))),
    ).toEqual(ACCEPTED);
    const row = await outboxRow(t);
    expect(row).toMatchObject({ status: "exhausted", attemptCount: 2, lastErrorCode: "HTTP_410" });
    expect(noLease(row)).toEqual([undefined, undefined, undefined]);

    expect(await complete(t, worker.outboxId, worker.leaseToken, { kind: "sent" })).toBe("ignored");
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", attemptCount: 2, lastErrorCode: "HTTP_410" });
  });

  it("the same late callback replayed with the same key changes nothing further", async () => {
    const t = makeTest();
    await secondAttemptInFlight(t);
    const body = eventWritebackBody(eventIdOf(1), { idempotencyKey: "cb-k2", outcome: "exhausted", errorCode: "HTTP_410", providerRef: undefined });
    await postSigned(t, PATH, body);
    const before = await snapshot(t);
    expect(await answer(postSigned(t, PATH, body))).toEqual(ACCEPTED);
    expect(await snapshot(t)).toEqual(before);
  });
});

describe("REQ-033-AC4: a receipt written before this change cannot skip the effect", () => {
  async function receipt(t: T, body: Record<string, unknown>, effectVersion?: number) {
    const canonical = canonicalizeJson(body);
    if (!canonical.ok) throw new Error("expected a canonical body");
    const hash = await sha256Hex(canonical.value);
    await t.run(async (ctx) =>
      ctx.db.insert("automationReceipts", {
        operation: "events.writeback",
        idempotencyKey: String(body.idempotencyKey),
        eventId: String(body.eventId),
        canonicalPayloadHash: hash,
        responseStatus: 200,
        outcome: "accepted",
        createdAt: NOON - 3_600_000,
        ...(effectVersion === undefined ? {} : { effectVersion }),
      }),
    );
  }

  it("a receipt with effect version 0 is applied again, like one with no version", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const body = eventWritebackBody(eventIdOf(1));
    await receipt(t, body, 0);
    expect(await answer(postSigned(t, PATH, body))).toEqual(ACCEPTED);
    expect(await outboxRow(t)).toMatchObject({ status: "sent", providerRef: "ref-1" });
    const receipts = await receiptRows(t);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].effectVersion).toBe(1);
  });

  it("an old receipt for an exhausted callback exhausts the row", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const body = eventWritebackBody(eventIdOf(1), { outcome: "exhausted", errorCode: "HTTP_410", providerRef: undefined });
    await receipt(t, body);
    await postSigned(t, PATH, body);
    expect(await outboxRow(t)).toMatchObject({ status: "exhausted", lastErrorCode: "HTTP_410" });
  });

  it("a receipt that already has the current effect version stands: the row is not touched again", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const body = eventWritebackBody(eventIdOf(1));
    await receipt(t, body, 1);
    const before = await outboxRows(t);
    expect(await answer(postSigned(t, PATH, body))).toEqual(ACCEPTED);
    expect(await outboxRows(t)).toEqual(before);
  });

  it("an old receipt for an event that no longer exists is not a success", async () => {
    const t = makeTest();
    const body = eventWritebackBody("evt_gone_1");
    await receipt(t, body);
    expect(await answer(postSigned(t, PATH, body))).toEqual(refusal(404, "EVENT_NOT_FOUND"));
  });
});

describe("REQ-032-AC1/AC2: the failure endpoint records a sanitized failure linked to the event id", () => {
  const report = (overrides: Record<string, unknown> = {}) =>
    failureBody({
      eventId: eventIdOf(1),
      idempotencyKey: "fail:1",
      failureClass: "permanent",
      errorCode: "WORKFLOW_ERROR",
      correlationId: "corr-5",
      ...overrides,
    });

  it.each([
    ["an error message instead of a code", { errorCode: "Error: connect ECONNREFUSED at line 3" }],
    ["a lower case code", { errorCode: "timeout" }],
    ["a code of 65 characters", { errorCode: `E${"X".repeat(64)}` }],
    ["a free text field", { message: "boom" }],
    ["a body field", { body: "{}" }],
    ["a workflow id with a space or a secret-like value", { workflowId: "wf notify" }],
    ["an execution id with a slash", { executionId: "exec/77" }],
    ["a failure class that is not in the contract", { failureClass: "catastrophic" }],
  ])("%s is refused and nothing is stored", async (_name, overrides) => {
    const t = makeTest();
    await seedEvent(t, { status: "sent" });
    const before = await snapshot(t);
    expect(await answer(postSigned(t, FAILURES, report(overrides)))).toEqual(refusal(400, "INVALID_PAYLOAD"));
    expect(await snapshot(t)).toEqual(before);
  });

  it("the same report again is one row; the same key with another body is refused and adds none", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "sent" });
    const body = report();
    expect(await answer(postSigned(t, FAILURES, body))).toEqual({ status: 200, body: { ok: true, outcome: "recorded" } });
    expect(await answer(postSigned(t, FAILURES, body))).toEqual({ status: 200, body: { ok: true, outcome: "recorded" } });
    expect(await failureRows(t)).toHaveLength(1);
    expect(await answer(postSigned(t, FAILURES, report({ errorCode: "OTHER_ERROR" })))).toEqual(refusal(409, "IDEMPOTENCY_KEY_REUSED"));
    expect(await failureRows(t)).toHaveLength(1);
  });

  it("two reports with different keys for one event are two rows, both linked to the event id", async () => {
    const t = makeTest();
    await seedEvent(t, { status: "exhausted", lastErrorCode: "HTTP_503" });
    await postSigned(t, FAILURES, report({ idempotencyKey: "fail:1" }));
    await postSigned(t, FAILURES, report({ idempotencyKey: "fail:2", correlationId: "corr-6" }));
    const rows = await failureRows(t);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.eventId)).toEqual([eventIdOf(1), eventIdOf(1)]);
  });

  it("a report never moves the outbox row, whatever its state", async () => {
    for (const status of ["pending", "delivering", "sent", "exhausted"] as const) {
      const t = makeTest();
      await seedEvent(t, {
        status,
        ...(status === "delivering" ? { leaseToken: "held", leaseExpiresAt: NOON + 60_000 } : {}),
        ...(status === "exhausted" ? { lastErrorCode: "HTTP_400" } : {}),
      });
      const before = await outboxRows(t);
      await postSigned(t, FAILURES, report());
      expect(await outboxRows(t), status).toEqual(before);
      expect(await failureRows(t), status).toHaveLength(1);
    }
  });
});

describe("no secret, signature or body is logged", () => {
  it("nothing is written to the console by any callback, refusal, report or dispatch", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    const t = makeTest();
    await deliveringRow(t);
    await seedEvent(t, { n: 2 });
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1)));
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1)), { secret: `${SECRET}x` });
    await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { outcome: "failed", errorCode: "bad code" }));
    await postSigned(t, PATH, eventWritebackBody("evt_missing_1"));
    await postSigned(t, FAILURES, failureBody({ eventId: eventIdOf(2) }));
    installMockN8n(respond(503));
    await dispatch(t);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("a refusal answers a code only: no secret, signature or body is echoed", async () => {
    const t = makeTest();
    await deliveringRow(t);
    const response = await postSigned(t, PATH, eventWritebackBody(eventIdOf(1), { providerRef: "ref-visible-1" }), { secret: `${SECRET}x` });
    const text = await response.text();
    expect(text).toBe(JSON.stringify({ ok: false, code: "INVALID_SIGNATURE" }));
    for (const leak of [SECRET, "v1=", "ref-visible-1", eventIdOf(1)]) expect(text).not.toContain(leak);
  });
});
