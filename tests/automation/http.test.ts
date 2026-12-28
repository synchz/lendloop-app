// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_BODY_BYTES } from "../../convex/domain/automationContract";
import { buildSigningMessage, hmacSha256Hex, signAutomationRequest } from "../../convex/lib/signatures";
import {
  NOON,
  NOON_SECONDS,
  PATHS,
  SECRET,
  TODAY,
  eventWritebackBody,
  failureBody,
  freezeClock,
  makeTest,
  outbox,
  postRawSigned,
  postSigned,
  queryBody,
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
 * The signed HTTP contract end to end in the Convex test runtime (REQ-023-AC2,
 * AC4, REQ-024-AC1/AC2, REQ-025-AC1..AC4). Fixed UTC clock, random signing key.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const WRITE_PATHS = [PATHS.remindersWriteback, PATHS.eventsWriteback, PATHS.failures] as const;
const ALL_PATHS = [PATHS.overdueQuery, ...WRITE_PATHS] as const;

// A value that must never come back in a response.
const PROBE = "probe-value-that-must-not-be-echoed";

function errorBody(code: string) {
  return { ok: false, code };
}

async function expectNothingWritten(t: T) {
  expect(await writtenRows(t)).toEqual({ receipts: [], reminders: [], failures: [], outbox: [] });
}

async function approvedLoan(t: T) {
  const world = await seedWorld(t);
  const requestId = await seedRequest(t, world, { status: "approved", startDate: "2026-12-15", endDate: "2026-12-20" });
  return { world, requestId };
}

describe("routes: four POST endpoints and nothing else", () => {
  it.each(ALL_PATHS)("%s does not answer GET, PUT, PATCH or DELETE", async (path) => {
    const t = makeTest();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const response = await t.fetch(path, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  });

  it.each([
    "/api/automation/v1/overdue/query/",
    "/api/automation/v1/overdue",
    "/api/automation/v1/failures/extra",
    "/api/automation/v2/failures",
    "/api/automation/failures",
    "/webhook/lendloop/v1/events",
    "/api/automation/v1/events",
  ])("%s is not a route", async (path) => {
    const t = makeTest();
    const response = await postSigned(t, path, failureBody());
    expect(response.status).toBe(404);
    await expectNothingWritten(t);
  });
});

describe("REQ-025-AC1: a valid signed request on each route", () => {
  it("overdue query answers a valid empty page when nothing is overdue", async () => {
    const t = makeTest();
    const { status, body } = await readJson(await postSigned(t, PATHS.overdueQuery, queryBody()));
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, schemaVersion: 1, reminderDateUtc: TODAY, items: [], nextCursor: null });
  });

  // Changed on purpose by TASK-OVERDUE: the query used to ignore its cursor and always
  // answer an empty page, so any well-formed cursor was accepted. The cursor now names
  // a position, so one that this server did not make is refused with a stable code.
  // The overdue selection itself is tested in tests/overdue and tests/integration/overdue.
  it("overdue query refuses a cursor it did not issue and accepts the largest page", async () => {
    const t = makeTest();
    const withCursor = await readJson(await postSigned(t, PATHS.overdueQuery, queryBody({ cursor: "abc-1" })));
    expect(withCursor.status).toBe(400);
    expect(withCursor.body).toEqual({ ok: false, code: "INVALID_PAYLOAD" });
    expect((await postSigned(t, PATHS.overdueQuery, queryBody({ limit: 100 }))).status).toBe(200);
  });

  it("failures records one row of identifiers and a stable code", async () => {
    const t = makeTest();
    const { status, body } = await readJson(
      await postSigned(t, PATHS.failures, failureBody({ workflowId: "wf_01", executionId: "123", correlationId: "corr-9" })),
    );
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, outcome: "recorded" });
    const rows = await writtenRows(t);
    expect(rows.failures).toHaveLength(1);
    expect(rows.failures[0]).toMatchObject({
      eventId: "evt_example_1",
      failureClass: "transient",
      errorCode: "TIMEOUT",
      workflowId: "wf_01",
      executionId: "123",
      correlationId: "corr-9",
    });
    expect(rows.failures[0].receivedAt).toBeGreaterThanOrEqual(NOON);
    expect(rows.failures[0].receivedAt).toBeLessThan(NOON + 1000);
  });

  it("reminder write-back records the outcome of an overdue loan", async () => {
    const t = makeTest();
    const { requestId } = await approvedLoan(t);
    const { status, body } = await readJson(await postSigned(t, PATHS.remindersWriteback, reminderBody(requestId)));
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, outcome: "recorded" });
    const rows = await writtenRows(t);
    expect(rows.reminders).toHaveLength(1);
    expect(rows.reminders[0]).toMatchObject({
      requestId,
      reminderDateUtc: TODAY,
      reminderKey: `${requestId}:${TODAY}`,
      outcome: "sent",
      providerRef: "msg-0001",
    });
  });

  it("event write-back is accepted for a known event", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "pending");
    const { status, body } = await readJson(await postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1")));
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, outcome: "accepted" });
  });

  it("answers JSON with no caching on success and on failure", async () => {
    const t = makeTest();
    const ok = await postSigned(t, PATHS.failures, failureBody());
    const bad = await postSigned(t, PATHS.failures, failureBody(), { secret: `${SECRET}x` });
    for (const response of [ok, bad]) {
      expect(response.headers.get("Content-Type")).toBe("application/json");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
  });
});

describe("REQ-025-AC4: with no secret configured no request is served", () => {
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["spaces", "   "],
    ["31 bytes, one short of the minimum", "k".repeat(31)],
    ["31 bytes in 16 characters", `${"é".repeat(15)}k`],
  ])("answers 503 AUTOMATION_NOT_CONFIGURED when the secret is %s, on every route", async (_name, value) => {
    vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", value);
    const t = makeTest();
    const { requestId } = await approvedLoan(t);
    await seedOutbox(t, "evt_known_1", "pending");
    const requests: Array<[string, Record<string, unknown>]> = [
      [PATHS.overdueQuery, queryBody()],
      [PATHS.remindersWriteback, reminderBody(requestId)],
      [PATHS.eventsWriteback, eventWritebackBody("evt_known_1")],
      [PATHS.failures, failureBody()],
    ];
    const before = await writtenRows(t);
    for (const [path, body] of requests) {
      // Correctly signed with the key the sender holds; the server has none.
      const answer = await readJson(await postSigned(t, path, body));
      expect(answer.status, path).toBe(503);
      expect(answer.body, path).toEqual(errorBody("AUTOMATION_NOT_CONFIGURED"));
    }
    expect(await writtenRows(t)).toEqual(before);
  });
});

describe("REQ-025-AC1/AC3: requests are refused before any side effect", () => {
  it.each(WRITE_PATHS)("%s: each transport defect has its own code and writes nothing", async (path) => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "pending");
    const body =
      path === PATHS.failures ? failureBody() : path === PATHS.eventsWriteback ? eventWritebackBody("evt_known_1") : reminderBody("req1");
    const before = await writtenRows(t);

    const cases: Array<[string, () => Promise<Response>, number, string]> = [
      ["a wrong media type", () => postSigned(t, path, body, { headers: { "Content-Type": "text/plain" } }), 415, "UNSUPPORTED_MEDIA_TYPE"],
      ["an empty signature", () => postSigned(t, path, body, { headers: { "X-LendLoop-Signature": "" } }), 400, "INVALID_HEADERS"],
      ["a decimal timestamp", () => postSigned(t, path, body, { headers: { "X-LendLoop-Timestamp": "1798459200.5" } }), 400, "INVALID_HEADERS"],
      ["an event id with a colon", () => postSigned(t, path, body, { headers: { "X-LendLoop-Event-Id": "a:b" } }), 400, "INVALID_HEADERS"],
      ["an unsupported signature version", () => postSigned(t, path, body, { headers: { "X-LendLoop-Signature": `v2=${"a".repeat(64)}` } }), 400, "UNSUPPORTED_VERSION"],
      ["a stale timestamp", () => postSigned(t, path, body, { timestampSeconds: NOON_SECONDS - 301 }), 401, "STALE_TIMESTAMP"],
      ["a future timestamp", () => postSigned(t, path, body, { timestampSeconds: NOON_SECONDS + 301 }), 401, "STALE_TIMESTAMP"],
      ["another secret", () => postSigned(t, path, body, { secret: `${SECRET}x` }), 401, "INVALID_SIGNATURE"],
      ["a flipped signature", () => flippedSignature(t, path, body), 401, "INVALID_SIGNATURE"],
      ["a signature made for another route", () => signedForAnotherRoute(t, path, body), 401, "INVALID_SIGNATURE"],
    ];
    for (const [name, send, status, code] of cases) {
      const answer = await readJson(await send());
      expect(answer.status, name).toBe(status);
      expect(answer.body, name).toEqual(errorBody(code));
    }
    expect(await writtenRows(t)).toEqual(before);
  });

  it("accepts a timestamp exactly 300 seconds old and exactly 300 ahead", async () => {
    const t = makeTest();
    for (const [n, offset] of [
      [1, -300],
      [2, 300],
    ] as const) {
      const response = await postSigned(t, PATHS.failures, failureBody({ eventId: `evt_edge_${n}`, idempotencyKey: `edge:${n}` }), {
        timestampSeconds: NOON_SECONDS + offset,
      });
      expect(response.status, String(offset)).toBe(200);
    }
  });

  it("refuses a body whose event id differs from the header", async () => {
    const t = makeTest();
    const text = '{"errorCode":"TIMEOUT","eventId":"evt_other","failureClass":"transient","idempotencyKey":"fail:x:1","schemaVersion":1}';
    const answer = await readJson(await postRawSigned(t, PATHS.failures, text, { eventId: "evt_example_1" }));
    expect(answer.status).toBe(400);
    expect(answer.body).toEqual(errorBody("EVENT_ID_MISMATCH"));
    await expectNothingWritten(t);
  });

  it.each([
    ["extra whitespace", JSON.stringify(failureBody(), null, 1)],
    ["keys out of order", JSON.stringify(failureBody())],
    ["a float", '{"errorCode":"TIMEOUT","eventId":"evt_example_1","failureClass":"transient","idempotencyKey":"k","schemaVersion":1.0}'],
    ["text that is not JSON", "hello"],
  ])("refuses a non-canonical body (%s) even when it is correctly signed", async (_name, text) => {
    const t = makeTest();
    const answer = await readJson(await postRawSigned(t, PATHS.failures, text, { eventId: "evt_example_1" }));
    expect(answer.status).toBe(400);
    expect(answer.body).toEqual(errorBody("INVALID_PAYLOAD"));
    await expectNothingWritten(t);
  });

  it("refuses a body that is not valid UTF-8 and a body that is too large", async () => {
    const t = makeTest();
    const bytes = await t.fetch(PATHS.failures, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-LendLoop-Timestamp": String(NOON_SECONDS),
        "X-LendLoop-Event-Id": "evt_example_1",
        "X-LendLoop-Signature": `v1=${"a".repeat(64)}`,
      },
      body: new Uint8Array([0x7b, 0xff, 0x7d]),
    });
    expect(await readJson(bytes)).toMatchObject({ status: 400, body: errorBody("INVALID_PAYLOAD") });

    const big = JSON.stringify({ eventId: "evt_example_1", pad: "x".repeat(MAX_BODY_BYTES) });
    const answer = await readJson(await postRawSigned(t, PATHS.failures, big, { eventId: "evt_example_1" }));
    expect(answer.status).toBe(413);
    expect(answer.body).toEqual(errorBody("PAYLOAD_TOO_LARGE"));
    await expectNothingWritten(t);
  });

  it("checks the signature before the schema, so an unsigned probe learns nothing about it", async () => {
    const t = makeTest();
    const answer = await readJson(
      await postSigned(t, PATHS.failures, { eventId: "evt_example_1", bogus: true }, { secret: `${SECRET}x` }),
    );
    expect(answer).toMatchObject({ status: 401, body: errorBody("INVALID_SIGNATURE") });
  });
});

describe("REQ-023-AC2/AC3: the body is checked against a strict schema", () => {
  const withoutKey = (key: string) => {
    const body = failureBody();
    delete body[key];
    return body;
  };

  it.each([
    ["an unknown key", failureBody({ message: "boom" })],
    ["a raw payload", failureBody({ payload: { a: 1 } })],
    ["a class outside the allowlist", failureBody({ failureClass: "fatal" })],
    ["a lower case error code", failureBody({ errorCode: "timeout" })],
    ["a missing idempotency key", withoutKey("idempotencyKey")],
    ["an idempotency key with a space", failureBody({ idempotencyKey: "a b" })],
    ["a text schema version", failureBody({ schemaVersion: "1" })],
  ])("failures refuses %s", async (_name, body) => {
    const t = makeTest();
    const answer = await readJson(await postSigned(t, PATHS.failures, body));
    expect(answer.status).toBe(400);
    expect(answer.body).toEqual(errorBody("INVALID_PAYLOAD"));
    await expectNothingWritten(t);
  });

  it("another integer schema version is UNSUPPORTED_VERSION", async () => {
    const t = makeTest();
    const answer = await readJson(await postSigned(t, PATHS.failures, failureBody({ schemaVersion: 2 })));
    expect(answer).toMatchObject({ status: 400, body: errorBody("UNSUPPORTED_VERSION") });
  });

  it.each([
    ["a forged overdue flag", { overdue: true }],
    ["a forged owner", { ownerId: "x" }],
    ["a forged role", { role: "admin" }],
    ["a forged trusted flag", { trusted: true }],
    ["a forged availability", { available: true }],
    ["an email address", { email: "someone@example.invalid" }],
  ])("no route accepts %s from n8n", async (_name, extra) => {
    const t = makeTest();
    const { requestId } = await approvedLoan(t);
    await seedOutbox(t, "evt_known_1", "pending");
    const requests: Array<[string, Record<string, unknown>]> = [
      [PATHS.overdueQuery, queryBody(extra)],
      [PATHS.remindersWriteback, reminderBody(requestId, extra)],
      [PATHS.eventsWriteback, eventWritebackBody("evt_known_1", extra)],
      [PATHS.failures, failureBody(extra)],
    ];
    const before = await writtenRows(t);
    for (const [path, body] of requests) {
      const answer = await readJson(await postSigned(t, path, body));
      expect(answer.status, path).toBe(400);
      expect(answer.body, path).toEqual(errorBody("INVALID_PAYLOAD"));
    }
    expect(await writtenRows(t)).toEqual(before);
  });

  it("the overdue query refuses a limit of 0, 101 and -1", async () => {
    const t = makeTest();
    for (const limit of [0, 101, -1]) {
      const answer = await readJson(await postSigned(t, PATHS.overdueQuery, queryBody({ limit })));
      expect(answer, String(limit)).toMatchObject({ status: 400, body: errorBody("INVALID_PAYLOAD") });
    }
  });
});

describe("REQ-023-AC4: errors carry a stable code and nothing else", () => {
  it("every refusal is exactly { ok: false, code } with no echoed input, secret or trace", async () => {
    const t = makeTest();
    const attempts: Array<() => Promise<Response>> = [
      () => postSigned(t, PATHS.failures, failureBody({ errorCode: PROBE })),
      () => postSigned(t, PATHS.failures, failureBody({ message: PROBE })),
      () => postSigned(t, PATHS.failures, failureBody(), { secret: `${PROBE}${SECRET}` }),
      () => postSigned(t, PATHS.failures, failureBody(), { timestampSeconds: 1 }),
      () => postSigned(t, PATHS.failures, failureBody(), { headers: { "Content-Type": PROBE } }),
      () => postRawSigned(t, PATHS.failures, PROBE, { eventId: "evt_example_1" }),
      () => postSigned(t, PATHS.remindersWriteback, reminderBody("missing_request_id")),
    ];
    for (const send of attempts) {
      const answer = await readJson(await send());
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(Object.keys(answer.body as object).sort()).toEqual(["code", "ok"]);
      expect((answer.body as { ok: boolean }).ok).toBe(false);
      expect((answer.body as { code: string }).code).toMatch(/^[A-Z][A-Z0-9_]{0,63}$/);
      for (const leak of [PROBE, SECRET, "stack", "Error:", " at ", "node_modules", "convex/"]) {
        expect(answer.text, leak).not.toContain(leak);
      }
    }
  });
});

describe("REQ-024-AC2/AC3: write-back answers and rows hold no personal data", () => {
  it("answers only the outcome, even for a loan with a borrower and an owner", async () => {
    const t = makeTest();
    const { world, requestId } = await approvedLoan(t);
    const answer = await readJson(await postSigned(t, PATHS.remindersWriteback, reminderBody(requestId)));
    expect(answer.body).toEqual({ ok: true, outcome: "recorded" });
    for (const leak of [String(world.ownerId), String(world.borrowerId), "Cordless", "synthetic", "issuer"]) {
      expect(answer.text).not.toContain(leak);
    }
  });

  // Changed on purpose by TASK-DISPATCH: the event write-back used to be validated
  // and receipted only. It now applies the outcome to the outbox row (the dispatch
  // tests in tests/dispatch/callback.test.ts cover every outcome).
  it("applies a sent outcome to the outbox row and changes nothing else about it", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "pending");
    const [before] = await outbox(t);
    await postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1"));
    const [after] = await outbox(t);
    expect(after).toMatchObject({ status: "sent", providerRef: "ref-1" });
    expect({ ...after, status: before.status, providerRef: undefined, updatedAt: before.updatedAt }).toEqual({
      ...before,
      providerRef: undefined,
    });
  });
});

/* ---------- helpers that build a defective request ---------- */

// Signs correctly for `path`, then changes the last character of the signature.
async function flippedSignature(t: T, path: string, body: Record<string, unknown>) {
  const signed = await signAutomationRequest({
    secret: SECRET,
    timestampSeconds: NOON_SECONDS,
    eventId: String(body.eventId),
    method: "POST",
    path,
    body,
  });
  if (!signed.ok) throw new Error(`test request could not be signed: ${signed.code}`);
  const signature = signed.value.headers["X-LendLoop-Signature"];
  const flipped = `${signature.slice(0, -1)}${signature.endsWith("0") ? "1" : "0"}`;
  return t.fetch(path, {
    method: "POST",
    headers: { ...signed.value.headers, "X-LendLoop-Signature": flipped },
    body: signed.value.body,
  });
}

// Signs for the route that is not `path`, and sends it to `path`.
async function signedForAnotherRoute(t: T, path: string, body: Record<string, unknown>) {
  const other = path === PATHS.failures ? PATHS.eventsWriteback : PATHS.failures;
  const text = JSON.stringify(Object.fromEntries(Object.entries(body).sort(([a], [b]) => (a < b ? -1 : 1))));
  const timestamp = String(NOON_SECONDS);
  const eventId = String(body.eventId);
  const signature = await hmacSha256Hex(
    SECRET,
    buildSigningMessage({ timestamp, eventId, method: "POST", path: other, canonicalBody: text }),
  );
  return t.fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-LendLoop-Timestamp": timestamp,
      "X-LendLoop-Event-Id": eventId,
      "X-LendLoop-Signature": `v1=${signature}`,
    },
    body: text,
  });
}
