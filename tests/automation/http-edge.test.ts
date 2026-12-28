// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AUTOMATION_HTTP_STATUS,
  MAX_BODY_BYTES,
  automationStatusFor,
} from "../../convex/domain/automationContract";
import { signAutomationRequest } from "../../convex/lib/signatures";
import {
  NOON_SECONDS,
  NOON,
  PATHS,
  SECRET,
  eventWritebackBody,
  failureBody,
  freezeClock,
  makeTest,
  postRawSigned,
  postSigned,
  queryBody,
  readJson,
  reminderBody,
  restoreClock,
  seedOutbox,
  writtenRows,
  type T,
} from "./support";

/*
 * Extra negative and boundary cases for the four signed routes (REQ-023-AC1/AC4,
 * REQ-025-AC1/AC3/AC4). Fixed UTC clock, random signing key, synthetic rows.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const ROUTES = [PATHS.overdueQuery, PATHS.remindersWriteback, PATHS.eventsWriteback, PATHS.failures] as const;
const PROBE = "probe-value-that-must-not-be-echoed";
const EMPTY_ROWS = { receipts: [], reminders: [], failures: [], outbox: [] };

function bodyFor(path: string): Record<string, unknown> {
  if (path === PATHS.overdueQuery) return queryBody();
  if (path === PATHS.remindersWriteback) return reminderBody("req1");
  if (path === PATHS.eventsWriteback) return eventWritebackBody("evt_known_1");
  return failureBody();
}

async function signedRequest(path: string, body: Record<string, unknown>, timestampSeconds = NOON_SECONDS) {
  const signed = await signAutomationRequest({
    secret: SECRET,
    timestampSeconds,
    eventId: String(body.eventId),
    method: "POST",
    path,
    body,
  });
  if (!signed.ok) throw new Error(`test request could not be signed: ${signed.code}`);
  return signed.value;
}

function expectSafeRefusal(answer: { status: number; body: unknown; text: string }, code: string, status: number) {
  expect(answer.status).toBe(status);
  expect(answer.body).toEqual({ ok: false, code });
  for (const leak of [PROBE, SECRET, "stack", "Error:", " at ", "node_modules", "convex/", "<html"]) {
    expect(answer.text, leak).not.toContain(leak);
  }
}

async function expectUntouched(t: T) {
  expect(await writtenRows(t)).toEqual(EMPTY_ROWS);
}

describe("routes answer POST only, and only the four paths", () => {
  it.each(ROUTES)("%s: a GET, HEAD or OPTIONS request is not routed and writes nothing", async (path) => {
    const t = makeTest();
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      const response = await t.fetch(path, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.text()).not.toContain(SECRET);
    }
    await expectUntouched(t);
  });

  it.each(ROUTES)("%s: a GET that carries the signed headers is still not routed", async (path) => {
    const t = makeTest();
    const signed = await signedRequest(path, bodyFor(path));
    const response = await t.fetch(path, { method: "GET", headers: signed.headers });
    expect(response.status).toBe(404);
    await expectUntouched(t);
  });

  it.each([
    "/",
    "/api",
    "/api/automation",
    "/api/automation/v1",
    "/api/automation/v1/",
    "/api/automation/v1/unknown",
    "/api/automation/v1/failures/",
    "/api/automation/v1/FAILURES",
    "/api/automation/v1/events/writeback/extra",
    "/api/automation/v1/reminders",
    "/webhook/lendloop/v1/events",
  ])("a correctly signed POST to %s is not routed and writes nothing", async (path) => {
    const t = makeTest();
    const response = await postSigned(t, path, failureBody());
    const answer = await readJson(response);
    expect(answer.status).toBe(404);
    expect(answer.text).not.toContain(SECRET);
    expect(answer.text).not.toContain(PROBE);
    await expectUntouched(t);
  });
});

describe("a signature is bound to its route", () => {
  const pairs = ROUTES.flatMap((signedFor) => ROUTES.filter((sentTo) => sentTo !== signedFor).map((sentTo) => [signedFor, sentTo] as const));

  it.each(pairs)("a request signed for %s is refused at %s", async (signedFor, sentTo) => {
    const t = makeTest();
    const signed = await signedRequest(signedFor, failureBody());
    const response = await t.fetch(sentTo, { method: "POST", headers: signed.headers, body: signed.body });
    expectSafeRefusal(await readJson(response), "INVALID_SIGNATURE", 401);
    await expectUntouched(t);
  });
});

describe("invalid JSON is refused with a stable code before any side effect", () => {
  it.each(ROUTES)("%s", async (path) => {
    const t = makeTest();
    const texts = [
      "{",
      '{"eventId":"evt_example_1"',
      "",
      "null",
      "[]",
      '"evt_example_1"',
      "123",
      "{'eventId':'evt_example_1'}",
      '{"eventId":"evt_example_1",}',
      "{}{}",
      `{"eventId":"evt_example_1","note":"${PROBE}`,
    ];
    for (const text of texts) {
      const answer = await readJson(await postRawSigned(t, path, text, { eventId: "evt_example_1" }));
      expectSafeRefusal(answer, "INVALID_PAYLOAD", 400);
    }
    await expectUntouched(t);
  });

  it("an unsigned invalid body is INVALID_SIGNATURE, so garbage learns nothing about the schema", async () => {
    const t = makeTest();
    const answer = await readJson(await postRawSigned(t, PATHS.failures, "{", { eventId: "evt_example_1", secret: `${SECRET}x` }));
    expectSafeRefusal(answer, "INVALID_SIGNATURE", 401);
  });
});

describe("header defects over HTTP", () => {
  it.each(["X-LendLoop-Timestamp", "X-LendLoop-Event-Id", "X-LendLoop-Signature"])("%s absent", async (name) => {
    const t = makeTest();
    for (const path of ROUTES) {
      const signed = await signedRequest(path, bodyFor(path));
      const headers = { ...signed.headers };
      delete headers[name];
      const response = await t.fetch(path, { method: "POST", headers, body: signed.body });
      expectSafeRefusal(await readJson(response), "INVALID_HEADERS", 400);
    }
    await expectUntouched(t);
  });

  it.each([
    ["an upper case digest", (digest: string) => `v1=${digest.toUpperCase()}`, "INVALID_HEADERS", 400],
    ["an upper case scheme", (digest: string) => `V1=${digest}`, "INVALID_HEADERS", 400],
    ["a short digest", (digest: string) => `v1=${digest.slice(1)}`, "INVALID_HEADERS", 400],
    ["no scheme", (digest: string) => digest, "INVALID_HEADERS", 400],
    ["version 2 with the right digest", (digest: string) => `v2=${digest}`, "UNSUPPORTED_VERSION", 400],
    ["version 0", (digest: string) => `v0=${digest}`, "UNSUPPORTED_VERSION", 400],
  ])("a signature with %s", async (_name, rewrite, code, status) => {
    const t = makeTest();
    const signed = await signedRequest(PATHS.failures, failureBody());
    const digest = signed.headers["X-LendLoop-Signature"].slice(3);
    const response = await t.fetch(PATHS.failures, {
      method: "POST",
      headers: { ...signed.headers, "X-LendLoop-Signature": rewrite(digest) },
      body: signed.body,
    });
    expectSafeRefusal(await readJson(response), code, status);
    await expectUntouched(t);
  });

  it.each([
    ["an event id with a dot", "evt.example"],
    ["an event id of 129 characters", "e".repeat(129)],
    ["an empty event id", ""],
  ])("%s", async (_name, eventId) => {
    const t = makeTest();
    const answer = await readJson(await postSigned(t, PATHS.failures, failureBody(), { headers: { "X-LendLoop-Event-Id": eventId } }));
    expectSafeRefusal(answer, "INVALID_HEADERS", 400);
  });

  it.each(["", "1798459200.0", "-1", "01798459200", "1798459200000", "abc"])("a timestamp of %j", async (value) => {
    const t = makeTest();
    const answer = await readJson(await postSigned(t, PATHS.failures, failureBody(), { headers: { "X-LendLoop-Timestamp": value } }));
    expectSafeRefusal(answer, "INVALID_HEADERS", 400);
  });

  it.each([
    ["text/plain", "UNSUPPORTED_MEDIA_TYPE"],
    ["application/jsonx", "UNSUPPORTED_MEDIA_TYPE"],
    ["application/json; charset=utf-16", "UNSUPPORTED_MEDIA_TYPE"],
    ["application/json; charset=utf-8; extra=1", "UNSUPPORTED_MEDIA_TYPE"],
    ["multipart/form-data; boundary=x", "UNSUPPORTED_MEDIA_TYPE"],
    ["", "UNSUPPORTED_MEDIA_TYPE"],
  ])("content type %j is %s", async (value, code) => {
    const t = makeTest();
    const answer = await readJson(await postSigned(t, PATHS.failures, failureBody(), { headers: { "Content-Type": value } }));
    expectSafeRefusal(answer, code, 415);
    await expectUntouched(t);
  });

  it("accepts a charset parameter in any case", async () => {
    const t = makeTest();
    const answer = await readJson(
      await postSigned(t, PATHS.failures, failureBody(), { headers: { "Content-Type": "Application/JSON; charset=UTF-8" } }),
    );
    expect(answer.status).toBe(200);
  });
});

describe("timestamp window over HTTP, across the second and the UTC day", () => {
  it("applies the edge on the server's whole second, not its milliseconds", async () => {
    const t = makeTest();
    vi.setSystemTime(NOON + 999);
    const atEdge = await postSigned(t, PATHS.failures, failureBody({ eventId: "evt_edge_a", idempotencyKey: "edge-a" }), {
      timestampSeconds: NOON_SECONDS - 300,
    });
    expect(atEdge.status).toBe(200);
    const past = await readJson(
      await postSigned(t, PATHS.failures, failureBody({ eventId: "evt_edge_b", idempotencyKey: "edge-b" }), {
        timestampSeconds: NOON_SECONDS - 301,
      }),
    );
    expectSafeRefusal(past, "STALE_TIMESTAMP", 401);
    vi.setSystemTime(NOON - 1);
    const early = await readJson(
      await postSigned(t, PATHS.failures, failureBody({ eventId: "evt_edge_c", idempotencyKey: "edge-c" }), {
        timestampSeconds: NOON_SECONDS + 300,
      }),
    );
    expectSafeRefusal(early, "STALE_TIMESTAMP", 401);
    expect((await writtenRows(t)).receipts).toHaveLength(1);
  });

  it("holds across midnight UTC", async () => {
    const t = makeTest();
    const midnight = Date.parse("2026-12-29T00:00:00.000Z");
    vi.setSystemTime(midnight);
    const ok = await postSigned(t, PATHS.failures, failureBody({ eventId: "evt_day_a", idempotencyKey: "day-a" }), {
      timestampSeconds: midnight / 1000 - 300,
    });
    expect(ok.status).toBe(200);
    const stale = await readJson(
      await postSigned(t, PATHS.failures, failureBody({ eventId: "evt_day_b", idempotencyKey: "day-b" }), {
        timestampSeconds: midnight / 1000 - 301,
      }),
    );
    expectSafeRefusal(stale, "STALE_TIMESTAMP", 401);
  });

  it.each([0, 999999999999])("refuses a timestamp of %i", async (timestampSeconds) => {
    const t = makeTest();
    const answer = await readJson(await postSigned(t, PATHS.failures, failureBody(), { timestampSeconds }));
    expectSafeRefusal(answer, "STALE_TIMESTAMP", 401);
  });

  it("refuses a signed request that is replayed with a later timestamp header", async () => {
    const t = makeTest();
    const signed = await signedRequest(PATHS.failures, failureBody());
    const response = await t.fetch(PATHS.failures, {
      method: "POST",
      headers: { ...signed.headers, "X-LendLoop-Timestamp": String(NOON_SECONDS + 1) },
      body: signed.body,
    });
    expectSafeRefusal(await readJson(response), "INVALID_SIGNATURE", 401);
  });
});

describe("a missing or blank secret fails closed on every route, including for unsigned garbage", () => {
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["spaces", "   "],
    ["a tab and a line feed", "\t\n"],
  ])("503 when the secret is %s", async (_name, value) => {
    vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", value);
    const t = makeTest();
    for (const path of ROUTES) {
      const unsigned = await readJson(await t.fetch(path, { method: "POST", body: "{" }));
      expectSafeRefusal(unsigned, "AUTOMATION_NOT_CONFIGURED", 503);
      const signed = await readJson(await postSigned(t, path, bodyFor(path)));
      expectSafeRefusal(signed, "AUTOMATION_NOT_CONFIGURED", 503);
    }
    await expectUntouched(t);
  });
});

describe("body size over HTTP", () => {
  const prefix = '{"eventId":"evt_example_1","pad":"';
  const suffix = '"}';
  const bodyOfBytes = (bytes: number) => `${prefix}${"x".repeat(bytes - prefix.length - suffix.length)}${suffix}`;

  it("passes the size check at exactly the limit (then fails the schema) and refuses one byte more", async () => {
    const t = makeTest();
    const atLimit = await readJson(await postRawSigned(t, PATHS.failures, bodyOfBytes(MAX_BODY_BYTES), { eventId: "evt_example_1" }));
    expectSafeRefusal(atLimit, "INVALID_PAYLOAD", 400);
    const over = await readJson(await postRawSigned(t, PATHS.failures, bodyOfBytes(MAX_BODY_BYTES + 1), { eventId: "evt_example_1" }));
    expectSafeRefusal(over, "PAYLOAD_TOO_LARGE", 413);
    await expectUntouched(t);
  });

  it("counts bytes, not characters", async () => {
    const t = makeTest();
    const wide = `${prefix}${"é".repeat(8200)}${suffix}`;
    expect(wide.length).toBeLessThan(MAX_BODY_BYTES);
    const answer = await readJson(await postRawSigned(t, PATHS.failures, wide, { eventId: "evt_example_1" }));
    expectSafeRefusal(answer, "PAYLOAD_TOO_LARGE", 413);
  });

  it("refuses an oversize body whose signature is wrong with the size code, not the signature code", async () => {
    const t = makeTest();
    const answer = await readJson(
      await postRawSigned(t, PATHS.failures, bodyOfBytes(MAX_BODY_BYTES + 1), { eventId: "evt_example_1", secret: `${SECRET}x` }),
    );
    expectSafeRefusal(answer, "PAYLOAD_TOO_LARGE", 413);
  });
});

describe("the event id in the header and in the body, on every route", () => {
  it.each(ROUTES)("%s: a body event id that differs from the header is EVENT_ID_MISMATCH", async (path) => {
    const t = makeTest();
    const body = bodyFor(path);
    const keys = Object.keys({ ...body, eventId: "evt_mismatch_1" }).sort();
    const text = JSON.stringify({ ...body, eventId: "evt_mismatch_1" }, keys);
    const answer = await readJson(await postRawSigned(t, path, text, { eventId: String(body.eventId) }));
    expectSafeRefusal(answer, "EVENT_ID_MISMATCH", 400);
    await expectUntouched(t);
  });

  it.each(ROUTES)("%s: a body without an event id is INVALID_PAYLOAD", async (path) => {
    const t = makeTest();
    const answer = await readJson(await postRawSigned(t, path, '{"schemaVersion":1}', { eventId: "evt_example_1" }));
    expectSafeRefusal(answer, "INVALID_PAYLOAD", 400);
  });
});

describe("every refusal is a safe, listed code with the matching status", () => {
  it("answers exactly { ok: false, code } with a code from the contract and its own status", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "sent");
    const attempts: Array<() => Promise<Response>> = [
      () => postSigned(t, PATHS.failures, failureBody({ [PROBE]: PROBE })),
      () => postSigned(t, PATHS.failures, failureBody({ failureClass: PROBE })),
      () => postSigned(t, PATHS.failures, failureBody({ schemaVersion: 9 })),
      () => postSigned(t, PATHS.failures, failureBody(), { secret: `${PROBE}${SECRET}` }),
      () => postSigned(t, PATHS.failures, failureBody(), { timestampSeconds: 5 }),
      () => postSigned(t, PATHS.failures, failureBody(), { headers: { "Content-Type": PROBE } }),
      () => postSigned(t, PATHS.failures, failureBody(), { headers: { "X-LendLoop-Signature": `v1=${PROBE}` } }),
      () => postSigned(t, PATHS.failures, failureBody(), { headers: { "X-LendLoop-Event-Id": `${PROBE}:x` } }),
      () => postRawSigned(t, PATHS.failures, PROBE, { eventId: "evt_example_1" }),
      () => postSigned(t, PATHS.remindersWriteback, reminderBody(PROBE)),
      () => postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_missing_1")),
      () => postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined })),
      () => postSigned(t, PATHS.overdueQuery, queryBody({ limit: 0 })),
    ];
    for (const send of attempts) {
      const response = await send();
      const answer = await readJson(response);
      expect(Object.keys(answer.body as object).sort()).toEqual(["code", "ok"]);
      const body = answer.body as { ok: boolean; code: string };
      expect(body.ok).toBe(false);
      expect(Object.keys(AUTOMATION_HTTP_STATUS)).toContain(body.code);
      expect(answer.status).toBe(automationStatusFor(body.code as never));
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(response.headers.get("Content-Type")).toBe("application/json");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      for (const leak of [PROBE, SECRET, "stack", "Error:", " at ", "node_modules", "convex/"]) {
        expect(answer.text, leak).not.toContain(leak);
      }
    }
  });
});
