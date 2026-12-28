// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_BODY_BYTES, TIMESTAMP_SKEW_SECONDS } from "../../convex/domain/automationContract";
import {
  buildSigningMessage,
  constantTimeEqual,
  hmacSha256Hex,
  readWebhookSecret,
  signAutomationRequest,
  verifyAutomationRequest,
} from "../../convex/lib/signatures";
import { defineVectorSuite } from "../integration/contracts/shared-vector-suite";
import { NOON, NOON_SECONDS, PATHS, SECRET, freezeClock, restoreClock } from "./support";

/*
 * Signing and verification in the Convex-like edge runtime (no Node built-ins):
 * REQ-025-AC1 to AC4. The same golden vectors that run in Node run here too.
 */

defineVectorSuite("edge-runtime");

beforeEach(freezeClock);
afterEach(restoreClock);

const PATH = PATHS.failures;
const BODY = {
  schemaVersion: 1,
  eventId: "evt_example_1",
  idempotencyKey: "fail:evt_example_1:1",
  failureClass: "transient",
  errorCode: "TIMEOUT",
};

async function signed(over: { timestampSeconds?: number; secret?: string } = {}) {
  const result = await signAutomationRequest({
    secret: over.secret ?? SECRET,
    timestampSeconds: over.timestampSeconds ?? NOON_SECONDS,
    eventId: BODY.eventId,
    method: "POST",
    path: PATH,
    body: BODY,
  });
  if (!result.ok) throw new Error(`signing refused: ${result.code}`);
  return result.value;
}

function verify(
  request: { headers: Record<string, string>; body: string | Uint8Array },
  over: { nowMs?: number; secret?: string | null; headers?: Record<string, string> } = {},
) {
  return verifyAutomationRequest({
    // An explicit `secret: undefined` means "no secret"; leaving the key out means the real one.
    secret: "secret" in over ? over.secret : SECRET,
    method: "POST",
    path: PATH,
    headers: new Headers({ ...request.headers, ...over.headers }),
    rawBody: request.body,
    nowMs: over.nowMs ?? NOON,
  });
}

const refused = (code: string) => ({ ok: false, code });

describe("the signing secret comes only from the environment and fails closed", () => {
  it("reads LENDLOOP_WEBHOOK_SECRET", () => {
    expect(readWebhookSecret()).toBe(SECRET);
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["spaces only", "   "],
    ["a tab and a line feed", "\t\n"],
  ])("is null when %s", (_name, value) => {
    vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", value);
    expect(readWebhookSecret()).toBeNull();
  });

  it.each([null, undefined, "", "   "])("signing and verifying refuse a missing secret (%j)", async (secret) => {
    const request = await signed();
    expect(
      await signAutomationRequest({ secret, timestampSeconds: NOON_SECONDS, eventId: BODY.eventId, method: "POST", path: PATH, body: BODY }),
    ).toEqual(refused("AUTOMATION_NOT_CONFIGURED"));
    expect(await verify(request, { secret })).toEqual(refused("AUTOMATION_NOT_CONFIGURED"));
  });

  // The minimum is 32 bytes in UTF-8, not 32 characters (Decision 0014).
  const bytesOf = (text: string) => new TextEncoder().encode(text).length;
  const SHORT_SECRETS: Array<[string, string]> = [
    ["31 ASCII bytes", "a".repeat(31)],
    ["31 bytes from 16 characters (15 two-byte characters and one ASCII)", `${"é".repeat(15)}a`],
    ["31 bytes from 10 characters (7 four-byte characters and 3 ASCII)", `${"\u{1F6E0}".repeat(7)}abc`],
    ["a single byte", "a"],
  ];
  const LONG_ENOUGH_SECRETS: Array<[string, string]> = [
    ["32 ASCII bytes", "a".repeat(32)],
    ["32 bytes from 16 two-byte characters", "é".repeat(16)],
    ["32 bytes from 8 four-byte characters", "\u{1F6E0}".repeat(8)],
  ];

  it("the multi-byte fixtures have the byte lengths they claim", () => {
    for (const [name, secret] of SHORT_SECRETS.slice(0, 3)) expect(bytesOf(secret), name).toBe(31);
    for (const [name, secret] of LONG_ENOUGH_SECRETS) expect(bytesOf(secret), name).toBe(32);
    // The limit counts bytes: this secret has 16 characters but only 31 bytes.
    expect(SHORT_SECRETS[1][1]).toHaveLength(16);
  });

  it.each(SHORT_SECRETS)("readWebhookSecret is null for %s", (_name, value) => {
    vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", value);
    expect(readWebhookSecret()).toBeNull();
  });

  it.each(LONG_ENOUGH_SECRETS)("readWebhookSecret returns %s", (_name, value) => {
    vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", value);
    expect(readWebhookSecret()).toBe(value);
  });

  it.each(SHORT_SECRETS)("signAutomationRequest does not sign with %s", async (_name, secret) => {
    expect(
      await signAutomationRequest({ secret, timestampSeconds: NOON_SECONDS, eventId: BODY.eventId, method: "POST", path: PATH, body: BODY }),
    ).toEqual(refused("AUTOMATION_NOT_CONFIGURED"));
  });

  it.each(LONG_ENOUGH_SECRETS)("signAutomationRequest signs with %s, and the request verifies", async (_name, secret) => {
    const request = await signed({ secret });
    expect(request.headers["X-LendLoop-Signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(await verify(request, { secret })).toMatchObject({ ok: true });
  });

  it.each(SHORT_SECRETS)("verification also fails closed for %s", async (_name, secret) => {
    const request = await signed();
    expect(await verify(request, { secret })).toEqual(refused("AUTOMATION_NOT_CONFIGURED"));
  });

  it("never puts the secret or the signature in a refusal", async () => {
    const request = await signed();
    const results = [
      await verify(request, { secret: `${SECRET}x` }),
      await verify(request, { headers: { "X-LendLoop-Timestamp": String(NOON_SECONDS - 1000) } }),
      await verify(request, { secret: null }),
    ];
    for (const result of results) {
      expect(result.ok).toBe(false);
      expect(Object.keys(result).sort()).toEqual(["code", "ok"]);
      const text = JSON.stringify(result);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(request.headers["X-LendLoop-Signature"]);
    }
  });
});

describe("headers on a signed request", () => {
  it("are exactly the four contract headers with the documented formats", async () => {
    const { headers, body } = await signed();
    expect(Object.keys(headers).sort()).toEqual([
      "Content-Type",
      "X-LendLoop-Event-Id",
      "X-LendLoop-Signature",
      "X-LendLoop-Timestamp",
    ]);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["X-LendLoop-Timestamp"]).toMatch(/^[1-9][0-9]*$/);
    expect(headers["X-LendLoop-Signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(headers["X-LendLoop-Event-Id"]).toBe(BODY.eventId);
    expect(body).toBe(
      '{"errorCode":"TIMEOUT","eventId":"evt_example_1","failureClass":"transient","idempotencyKey":"fail:evt_example_1:1","schemaVersion":1}',
    );
  });

  it("signs the documented message", async () => {
    const { headers, body } = await signed();
    const message = buildSigningMessage({
      timestamp: headers["X-LendLoop-Timestamp"],
      eventId: BODY.eventId,
      method: "POST",
      path: PATH,
      canonicalBody: body,
    });
    expect(message).toBe(`v1\n${NOON_SECONDS}\nevt_example_1\nPOST\n${PATH}\n${body}`);
    expect(headers["X-LendLoop-Signature"]).toBe(`v1=${await hmacSha256Hex(SECRET, message)}`);
  });
});

describe("REQ-025-AC3: the timestamp window is plus or minus 300 seconds", () => {
  it("accepts exactly 300 seconds either way, refuses 301", async () => {
    expect(TIMESTAMP_SKEW_SECONDS).toBe(300);
    const request = await signed();
    expect((await verify(request, { nowMs: NOON + 300_000 })).ok).toBe(true);
    expect((await verify(request, { nowMs: NOON - 300_000 })).ok).toBe(true);
    expect(await verify(request, { nowMs: NOON + 301_000 })).toEqual(refused("STALE_TIMESTAMP"));
    expect(await verify(request, { nowMs: NOON - 301_000 })).toEqual(refused("STALE_TIMESTAMP"));
  });

  it("compares whole seconds, so milliseconds do not move the edge", async () => {
    const request = await signed();
    expect((await verify(request, { nowMs: NOON + 300_999 })).ok).toBe(true);
    expect(await verify(request, { nowMs: NOON + 301_000 })).toEqual(refused("STALE_TIMESTAMP"));
  });

  it("refuses a signed request from the past and from the future", async () => {
    const old = await signed({ timestampSeconds: NOON_SECONDS - 3600 });
    const future = await signed({ timestampSeconds: NOON_SECONDS + 3600 });
    expect(await verify(old)).toEqual(refused("STALE_TIMESTAMP"));
    expect(await verify(future)).toEqual(refused("STALE_TIMESTAMP"));
  });

  it("refuses a clock that is not a number instead of accepting everything", async () => {
    const request = await signed();
    expect((await verify(request, { nowMs: Number.NaN })).ok).toBe(false);
  });
});

describe("REQ-025-AC1: malformed headers are refused before the signature is checked", () => {
  it.each([
    ["a decimal timestamp", "X-LendLoop-Timestamp", "1798459200.5"],
    ["a signed timestamp", "X-LendLoop-Timestamp", "+1798459200"],
    ["a negative timestamp", "X-LendLoop-Timestamp", "-1"],
    ["a leading zero", "X-LendLoop-Timestamp", "01798459200"],
    ["an exponent", "X-LendLoop-Timestamp", "1e9"],
    ["a text timestamp", "X-LendLoop-Timestamp", "now"],
    ["an empty timestamp", "X-LendLoop-Timestamp", ""],
    ["a 13 digit timestamp", "X-LendLoop-Timestamp", "1798459200000"],
    ["an event id with a colon", "X-LendLoop-Event-Id", "a:b"],
    ["an event id with a dot", "X-LendLoop-Event-Id", "a.b"],
    ["an event id with a space", "X-LendLoop-Event-Id", "a b"],
    ["an empty event id", "X-LendLoop-Event-Id", ""],
    ["an event id of 129 characters", "X-LendLoop-Event-Id", "e".repeat(129)],
    ["an upper case signature", "X-LendLoop-Signature", `v1=${"A".repeat(64)}`],
    ["a short signature", "X-LendLoop-Signature", `v1=${"a".repeat(63)}`],
    ["a long signature", "X-LendLoop-Signature", `v1=${"a".repeat(65)}`],
    ["a signature with no version", "X-LendLoop-Signature", "a".repeat(64)],
    ["an empty signature", "X-LendLoop-Signature", ""],
  ])("refuses %s", async (_name, header, value) => {
    const request = await signed();
    expect(await verify(request, { headers: { [header]: value } })).toEqual(refused("INVALID_HEADERS"));
  });

  it.each(["v2", "v0", "v10", "v01"])("refuses signature version %s as unsupported", async (version) => {
    const request = await signed();
    expect(await verify(request, { headers: { "X-LendLoop-Signature": `${version}=${"a".repeat(64)}` } })).toEqual(
      refused("UNSUPPORTED_VERSION"),
    );
  });

  it("refuses a missing header of each kind", async () => {
    const request = await signed();
    for (const name of ["X-LendLoop-Timestamp", "X-LendLoop-Event-Id", "X-LendLoop-Signature"]) {
      const headers = { ...request.headers };
      delete headers[name];
      expect(await verify({ headers, body: request.body })).toEqual(refused("INVALID_HEADERS"));
    }
  });

  it("refuses a header source that has surrounding whitespace in the timestamp", async () => {
    const request = await signed();
    const source = {
      get: (name: string) => (name === "X-LendLoop-Timestamp" ? ` ${request.headers[name]}` : (request.headers[name] ?? null)),
    };
    expect(
      await verifyAutomationRequest({ secret: SECRET, method: "POST", path: PATH, headers: source, rawBody: request.body, nowMs: NOON }),
    ).toEqual(refused("INVALID_HEADERS"));
  });

  it("accepts the charset parameter on the media type and refuses anything else", async () => {
    const request = await signed();
    for (const ok of ["application/json", "application/json; charset=utf-8", "Application/JSON;charset=UTF-8"]) {
      expect((await verify(request, { headers: { "Content-Type": ok } })).ok, ok).toBe(true);
    }
    for (const bad of [
      "text/plain",
      "application/json; charset=latin1",
      "application/json; charset=utf-8; boundary=x",
      "application/jsonp",
      "application/x-www-form-urlencoded",
      "",
    ]) {
      expect(await verify(request, { headers: { "Content-Type": bad } }), bad).toEqual(refused("UNSUPPORTED_MEDIA_TYPE"));
    }
    const headers = { ...request.headers };
    delete headers["Content-Type"];
    expect(await verify({ headers, body: request.body })).toEqual(refused("UNSUPPORTED_MEDIA_TYPE"));
  });
});

describe("REQ-025-AC1: the signature binds timestamp, event id, method, path and body", () => {
  it("accepts the request as signed", async () => {
    const request = await signed();
    const result = await verify(request);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.eventId).toBe(BODY.eventId);
      expect(result.value.timestamp).toBe(NOON_SECONDS);
      expect(result.value.canonicalBody).toBe(request.body);
      expect(result.value.canonicalPayloadHash).toMatch(/^[0-9a-f]{64}$/);
      expect(result.value.body).toEqual(BODY);
    }
  });

  it("refuses a flipped signature character, another secret and another route", async () => {
    const request = await signed();
    const signature = request.headers["X-LendLoop-Signature"];
    const flipped = `${signature.slice(0, -1)}${signature.endsWith("0") ? "1" : "0"}`;
    expect(await verify(request, { headers: { "X-LendLoop-Signature": flipped } })).toEqual(refused("INVALID_SIGNATURE"));
    expect(await verify(request, { secret: `${SECRET}x` })).toEqual(refused("INVALID_SIGNATURE"));
    expect(
      await verifyAutomationRequest({
        secret: SECRET,
        method: "POST",
        path: PATHS.eventsWriteback,
        headers: new Headers(request.headers),
        rawBody: request.body,
        nowMs: NOON,
      }),
    ).toEqual(refused("INVALID_SIGNATURE"));
  });

  it("refuses a body that was changed after signing, as text or as bytes", async () => {
    const request = await signed();
    const changed = request.body.replace("TIMEOUT", "TIMEOUX");
    expect(await verify({ headers: request.headers, body: changed })).toEqual(refused("INVALID_SIGNATURE"));
    expect(await verify({ headers: request.headers, body: new TextEncoder().encode(changed) })).toEqual(
      refused("INVALID_SIGNATURE"),
    );
  });

  it("accepts the body as bytes or as text", async () => {
    const request = await signed();
    expect((await verify({ headers: request.headers, body: new TextEncoder().encode(request.body) })).ok).toBe(true);
    expect((await verify(request)).ok).toBe(true);
  });

  it("checks the signature before it parses the body", async () => {
    const request = await signed();
    expect(await verify({ headers: request.headers, body: "not json" })).toEqual(refused("INVALID_SIGNATURE"));
  });
});

describe("REQ-023-AC2: the body must be the canonical form, signed as received", () => {
  async function signText(text: string, eventId = BODY.eventId) {
    const timestamp = String(NOON_SECONDS);
    const signature = await hmacSha256Hex(SECRET, buildSigningMessage({ timestamp, eventId, method: "POST", path: PATH, canonicalBody: text }));
    return {
      headers: {
        "Content-Type": "application/json",
        "X-LendLoop-Timestamp": timestamp,
        "X-LendLoop-Event-Id": eventId,
        "X-LendLoop-Signature": `v1=${signature}`,
      },
      body: text,
    };
  }

  it.each([
    ["extra whitespace", JSON.stringify(BODY, null, 2)],
    ["unsorted keys", JSON.stringify(BODY)],
    ["a float that equals an integer", '{"eventId":"evt_example_1","schemaVersion":1.0}'],
    ["duplicate keys", '{"eventId":"evt_example_1","eventId":"evt_example_1"}'],
    ["a byte order mark", `﻿{"eventId":"evt_example_1"}`],
    ["text that is not JSON", "evt_example_1"],
    ["an array", "[1]"],
    ["null", "null"],
    ["a string", '"evt_example_1"'],
  ])("refuses %s even with a valid signature", async (_name, text) => {
    expect(await verify(await signText(text))).toEqual(refused("INVALID_PAYLOAD"));
  });

  it("refuses a body without an event id, or with a non-text one", async () => {
    expect(await verify(await signText('{"a":1}'))).toEqual(refused("INVALID_PAYLOAD"));
    expect(await verify(await signText('{"eventId":5}'))).toEqual(refused("INVALID_PAYLOAD"));
  });

  it("refuses a body whose event id differs from the header", async () => {
    const request = await signText('{"eventId":"evt_other"}', "evt_example_1");
    expect(await verify(request)).toEqual(refused("EVENT_ID_MISMATCH"));
  });

  it("refuses bytes that are not valid UTF-8 and a body above the size limit", async () => {
    const request = await signed();
    expect(await verify({ headers: request.headers, body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]) })).toEqual(
      refused("INVALID_PAYLOAD"),
    );
    const big = JSON.stringify({ eventId: "evt_example_1", pad: "x".repeat(MAX_BODY_BYTES) });
    expect(await verify({ headers: request.headers, body: big })).toEqual(refused("PAYLOAD_TOO_LARGE"));
    expect(await verify({ headers: request.headers, body: new TextEncoder().encode(big) })).toEqual(
      refused("PAYLOAD_TOO_LARGE"),
    );
  });

  it("measures the size limit in bytes, not characters", async () => {
    const request = await signed();
    const text = `{"eventId":"evt_example_1","pad":"${"é".repeat(MAX_BODY_BYTES / 2)}"}`;
    expect(await verify({ headers: request.headers, body: text })).toEqual(refused("PAYLOAD_TOO_LARGE"));
  });
});

describe("signAutomationRequest refuses what a receiver would refuse", () => {
  const base = { secret: SECRET, timestampSeconds: NOON_SECONDS, eventId: BODY.eventId, method: "POST", path: PATH, body: BODY };

  it.each([
    ["a fractional timestamp", { timestampSeconds: 1.5 }, "INVALID_HEADERS"],
    ["a negative timestamp", { timestampSeconds: -1 }, "INVALID_HEADERS"],
    ["a 13 digit timestamp", { timestampSeconds: 1798459200000 }, "INVALID_HEADERS"],
    ["NaN as the timestamp", { timestampSeconds: Number.NaN }, "INVALID_HEADERS"],
    ["an event id with a colon", { eventId: "a:b" }, "INVALID_HEADERS"],
    ["a lower case method", { method: "post" }, "INVALID_HEADERS"],
    ["a path with a space", { path: "/a b" }, "INVALID_HEADERS"],
    ["a path with a line feed", { path: "/a\nb" }, "INVALID_HEADERS"],
    ["a path without a leading slash", { path: "api/x" }, "INVALID_HEADERS"],
    ["a body with another event id", { body: { ...BODY, eventId: "evt_other" } }, "EVENT_ID_MISMATCH"],
    ["an array body", { body: [1] }, "INVALID_PAYLOAD"],
    ["a body with a fraction", { body: { ...BODY, n: 1.5 } }, "INVALID_PAYLOAD"],
    ["a body with undefined", { body: { ...BODY, n: undefined } }, "INVALID_PAYLOAD"],
    ["a body above the size limit", { body: { ...BODY, pad: "x".repeat(MAX_BODY_BYTES) } }, "PAYLOAD_TOO_LARGE"],
  ])("refuses %s", async (_name, over, code) => {
    expect(await signAutomationRequest({ ...base, ...over })).toEqual(refused(code));
  });
});

describe("constantTimeEqual", () => {
  it("compares whole strings", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual("a".repeat(67), `${"a".repeat(66)}b`)).toBe(false);
  });
});
