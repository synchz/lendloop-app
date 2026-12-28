import { describe, expect, it, vi } from "vitest";

import { MAX_BODY_BYTES, TIMESTAMP_SKEW_SECONDS } from "../../../convex/domain/automationContract";
import {
  buildSigningMessage,
  hmacSha256Hex,
  readWebhookSecret,
  signAutomationRequest,
  verifyAutomationRequest,
  type HeaderSource,
} from "../../../convex/lib/signatures";

/*
 * Signing and verification: malformed input, boundaries and fail-closed secret
 * handling (REQ-023-AC1/AC4, REQ-025-AC1/AC3/AC4). Fixed UTC clock; a fresh
 * random signing key per test run, nothing stored.
 */

const NOW_MS = Date.parse("2026-12-28T12:00:00.000Z");
const NOW_S = NOW_MS / 1000;
const PATH = "/api/automation/v1/failures";
const EVENT_ID = "evt_edge_1";
const SECRET = `${crypto.randomUUID()}${crypto.randomUUID()}`;
const PROBE = "probe-value-that-must-not-be-echoed";

const BODY = { schemaVersion: 1, eventId: EVENT_ID, idempotencyKey: "k1", failureClass: "transient", errorCode: "TIMEOUT" };

type Overrides = {
  headers?: Record<string, string | null>;
  method?: string;
  path?: string;
  secret?: string | null | undefined;
  rawBody?: string | Uint8Array;
  nowMs?: number;
};

function headerSource(map: Record<string, string | null>): HeaderSource {
  const lower = new Map(Object.entries(map).map(([key, value]) => [key.toLowerCase(), value]));
  return { get: (name) => lower.get(name.toLowerCase()) ?? null };
}

async function signedParts(body: Record<string, unknown> = BODY, timestampSeconds = NOW_S) {
  const signed = await signAutomationRequest({
    secret: SECRET,
    timestampSeconds,
    eventId: String(body.eventId),
    method: "POST",
    path: PATH,
    body,
  });
  if (!signed.ok) throw new Error(`test request could not be signed: ${signed.code}`);
  return signed.value;
}

async function verify(over: Overrides = {}, body: Record<string, unknown> = BODY, timestampSeconds = NOW_S) {
  const signed = await signedParts(body, timestampSeconds);
  return verifyAutomationRequest({
    // An explicit undefined means "no secret", so test for the key, not the value.
    secret: "secret" in over ? over.secret : SECRET,
    method: over.method ?? "POST",
    path: over.path ?? PATH,
    headers: headerSource({ ...signed.headers, ...over.headers }),
    rawBody: over.rawBody ?? signed.body,
    nowMs: over.nowMs ?? NOW_MS,
  });
}

// Signs exactly `text` (which need not be canonical) with the headers given.
async function verifyRaw(text: string | Uint8Array, headers: Record<string, string> = {}, eventId = EVENT_ID, nowMs = NOW_MS) {
  const signedText = typeof text === "string" ? text : new TextDecoder("utf-8", { ignoreBOM: true }).decode(text);
  const signature = await hmacSha256Hex(
    SECRET,
    buildSigningMessage({ timestamp: String(NOW_S), eventId, method: "POST", path: PATH, canonicalBody: signedText }),
  );
  return verifyAutomationRequest({
    secret: SECRET,
    method: "POST",
    path: PATH,
    headers: headerSource({
      "Content-Type": "application/json",
      "X-LendLoop-Timestamp": String(NOW_S),
      "X-LendLoop-Event-Id": eventId,
      "X-LendLoop-Signature": `v1=${signature}`,
      ...headers,
    }),
    rawBody: text,
    nowMs,
  });
}

const fails = (code: string) => ({ ok: false, code });

describe("a correctly signed request verifies (control case)", () => {
  it("returns the event id, the timestamp and the canonical body", async () => {
    const result = await verify();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.eventId).toBe(EVENT_ID);
      expect(result.value.timestamp).toBe(NOW_S);
      expect(result.value.body).toEqual(BODY);
    }
  });

  it("gives the same body text and hash for any key insertion order of the same data", async () => {
    const reordered = { errorCode: "TIMEOUT", failureClass: "transient", idempotencyKey: "k1", eventId: EVENT_ID, schemaVersion: 1 };
    const one = await verify({}, BODY);
    const two = await verify({}, reordered);
    expect(one.ok && two.ok).toBe(true);
    if (one.ok && two.ok) {
      expect(two.value.canonicalBody).toBe(one.value.canonicalBody);
      expect(two.value.canonicalPayloadHash).toBe(one.value.canonicalPayloadHash);
    }
  });

  it("gives a different hash when any value differs", async () => {
    const one = await verify({}, BODY);
    const two = await verify({}, { ...BODY, errorCode: "OTHER" });
    expect(one.ok && two.ok && one.value.canonicalPayloadHash !== two.value.canonicalPayloadHash).toBe(true);
  });
});

describe("malformed headers", () => {
  it.each(["X-LendLoop-Timestamp", "X-LendLoop-Event-Id", "X-LendLoop-Signature"])("refuses a request with no %s", async (name) => {
    expect(await verify({ headers: { [name]: null } })).toEqual(fails("INVALID_HEADERS"));
  });

  it.each([
    ["empty", ""],
    ["letters", "abc"],
    ["a minus sign", "-1"],
    ["a plus sign", "+1798459200"],
    ["a decimal point", "1798459200.0"],
    ["an exponent", "1.7984592e9"],
    ["a leading zero", "01798459200"],
    ["hexadecimal", "0x6b1f0a40"],
    ["thirteen digits", "1798459200000"],
    ["a trailing space", "1798459200 "],
    ["an Arabic-Indic digit", "١٢٣"],
    ["milliseconds as an ISO date", "2026-12-28T12:00:00Z"],
  ])("refuses a timestamp that is %s", async (_name, value) => {
    expect(await verify({ headers: { "X-LendLoop-Timestamp": value } })).toEqual(fails("INVALID_HEADERS"));
  });

  it.each([
    ["empty", ""],
    ["a colon", "a:b"],
    ["a dot", "a.b"],
    ["a space", "a b"],
    ["129 characters", "x".repeat(129)],
    ["a non-ASCII letter", "évt"],
    ["a tab", "a\tb"],
  ])("refuses an event id with %s", async (_name, value) => {
    expect(await verify({ headers: { "X-LendLoop-Event-Id": value } })).toEqual(fails("INVALID_HEADERS"));
  });

  it("accepts an event id of exactly 128 characters", async () => {
    const eventId = "e".repeat(128);
    expect((await verify({}, { ...BODY, eventId })).ok).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["only the prefix", "v1="],
    ["a short digest", `v1=${"a".repeat(63)}`],
    ["a long digest", `v1=${"a".repeat(65)}`],
    ["a non-hex digest", `v1=${"g".repeat(64)}`],
    ["no prefix", "a".repeat(64)],
    ["an upper case prefix", `V1=${"a".repeat(64)}`],
    ["a space before the digest", `v1= ${"a".repeat(63)}`],
    ["a trailing space", `v1=${"a".repeat(64)} `],
    ["two signatures", `v1=${"a".repeat(64)},v1=${"b".repeat(64)}`],
    ["sha256 as the scheme", `sha256=${"a".repeat(64)}`],
  ])("refuses a signature header that is %s", async (_name, value) => {
    expect(await verify({ headers: { "X-LendLoop-Signature": value } })).toEqual(fails("INVALID_HEADERS"));
  });

  it("refuses a header block that carries a probe value without echoing it", async () => {
    const result = await verify({ headers: { "X-LendLoop-Timestamp": PROBE, "X-LendLoop-Event-Id": PROBE } });
    expect(result).toEqual(fails("INVALID_HEADERS"));
    expect(JSON.stringify(result)).not.toContain(PROBE);
  });
});

describe("signature version and case", () => {
  it.each(["v2", "v0", "v3", "v10", "v99999"])("answers UNSUPPORTED_VERSION for a well-formed %s signature", async (version) => {
    expect(await verify({ headers: { "X-LendLoop-Signature": `${version}=${"a".repeat(64)}` } })).toEqual(
      fails("UNSUPPORTED_VERSION"),
    );
  });

  it("refuses the correct digest under a v2 prefix", async () => {
    const signed = await signedParts();
    const digest = signed.headers["X-LendLoop-Signature"].slice(3);
    expect(await verify({ headers: { "X-LendLoop-Signature": `v2=${digest}` } })).toEqual(fails("UNSUPPORTED_VERSION"));
  });

  it("refuses an upper case digest even when it is the right digest", async () => {
    const signed = await signedParts();
    const digest = signed.headers["X-LendLoop-Signature"].slice(3);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await verify({ headers: { "X-LendLoop-Signature": `v1=${digest.toUpperCase()}` } })).toEqual(fails("INVALID_HEADERS"));
  });

  it("refuses a digest with one upper case hex letter", async () => {
    const signed = await signedParts();
    const digest = signed.headers["X-LendLoop-Signature"].slice(3);
    const index = digest.search(/[a-f]/);
    expect(index).toBeGreaterThanOrEqual(0);
    const mixed = `${digest.slice(0, index)}${digest[index].toUpperCase()}${digest.slice(index + 1)}`;
    expect(await verify({ headers: { "X-LendLoop-Signature": `v1=${mixed}` } })).toEqual(fails("INVALID_HEADERS"));
  });

  it("answers INVALID_SIGNATURE for a well-formed digest of the wrong message", async () => {
    expect(await verify({ headers: { "X-LendLoop-Signature": `v1=${"0".repeat(64)}` } })).toEqual(fails("INVALID_SIGNATURE"));
  });
});

describe("the event id in the header and in the body", () => {
  it("refuses a body event id that differs from the header, correctly signed", async () => {
    const text = JSON.stringify({ ...BODY, eventId: "evt_other_1" }, Object.keys({ ...BODY }).sort());
    expect(await verifyRaw(text, {}, EVENT_ID)).toEqual(fails("EVENT_ID_MISMATCH"));
  });

  it("compares case sensitively", async () => {
    const text = JSON.stringify({ ...BODY, eventId: EVENT_ID.toUpperCase() }, Object.keys({ ...BODY }).sort());
    expect(await verifyRaw(text, {}, EVENT_ID)).toEqual(fails("EVENT_ID_MISMATCH"));
  });

  it.each([
    ["a missing event id", '{"a":1}'],
    ["a numeric event id", '{"eventId":1}'],
    ["a null event id", '{"eventId":null}'],
    ["a list as the body", "[]"],
    ["null as the body", "null"],
    ["a string as the body", '"evt_edge_1"'],
    ["a number as the body", "7"],
  ])("answers INVALID_PAYLOAD for %s", async (_name, text) => {
    expect(await verifyRaw(text)).toEqual(fails("INVALID_PAYLOAD"));
  });

  it("checks the signature before the event id, so a forged mismatch learns nothing", async () => {
    const signed = await signedParts({ ...BODY, eventId: "evt_other_1" });
    const result = await verifyAutomationRequest({
      secret: SECRET,
      method: "POST",
      path: PATH,
      headers: headerSource({ ...signed.headers, "X-LendLoop-Event-Id": EVENT_ID }),
      rawBody: signed.body,
      nowMs: NOW_MS,
    });
    expect(result).toEqual(fails("INVALID_SIGNATURE"));
  });

  it("refuses to sign a body whose event id differs from the one given", async () => {
    const result = await signAutomationRequest({
      secret: SECRET,
      timestampSeconds: NOW_S,
      eventId: "evt_other_1",
      method: "POST",
      path: PATH,
      body: BODY,
    });
    expect(result).toEqual(fails("EVENT_ID_MISMATCH"));
  });
});

describe("method and path are part of the signature", () => {
  it.each(["GET", "PUT", "PATCH", "DELETE"])("refuses a request verified as %s", async (method) => {
    expect(await verify({ method })).toEqual(fails("INVALID_SIGNATURE"));
  });

  it.each([
    ["a trailing slash", `${PATH}/`],
    ["another route", "/api/automation/v1/events/writeback"],
    ["another version", "/api/automation/v2/failures"],
    ["another case", PATH.toUpperCase()],
    ["a query string", `${PATH}?x=1`],
    ["a doubled slash", `/${PATH}`],
    ["a dot segment", "/api/automation/v1/./failures"],
  ])("refuses a signature made for %s", async (_name, path) => {
    expect(await verify({ path })).toEqual(fails("INVALID_SIGNATURE"));
  });

  it("refuses to sign for a method or path that is not well formed", async () => {
    for (const [method, path] of [
      ["", PATH],
      ["po st", PATH],
      ["POST", ""],
      ["POST", "no-slash"],
      ["POST", "/with space"],
      ["POST", "/line\nbreak"],
    ] as const) {
      const result = await signAutomationRequest({ secret: SECRET, timestampSeconds: NOW_S, eventId: EVENT_ID, method, path, body: BODY });
      expect(result, `${method} ${path}`).toEqual(fails("INVALID_HEADERS"));
    }
  });
});

describe(`timestamp window of ${TIMESTAMP_SKEW_SECONDS} seconds`, () => {
  it("accepts exactly 300 seconds old and exactly 300 seconds ahead", async () => {
    expect((await verify({}, BODY, NOW_S - 300)).ok).toBe(true);
    expect((await verify({}, BODY, NOW_S + 300)).ok).toBe(true);
  });

  it("refuses 301 seconds old and 301 seconds ahead", async () => {
    expect(await verify({}, BODY, NOW_S - 301)).toEqual(fails("STALE_TIMESTAMP"));
    expect(await verify({}, BODY, NOW_S + 301)).toEqual(fails("STALE_TIMESTAMP"));
  });

  it("reads the server clock in whole seconds, so the sub-second part never moves the edge", async () => {
    // 999 ms into the second: still the same whole second.
    expect((await verify({ nowMs: NOW_MS + 999 }, BODY, NOW_S - 300)).ok).toBe(true);
    expect(await verify({ nowMs: NOW_MS + 999 }, BODY, NOW_S - 301)).toEqual(fails("STALE_TIMESTAMP"));
    // 1 ms before the second: still the previous whole second.
    expect((await verify({ nowMs: NOW_MS - 1 }, BODY, NOW_S + 299)).ok).toBe(true);
    expect(await verify({ nowMs: NOW_MS - 1 }, BODY, NOW_S + 300)).toEqual(fails("STALE_TIMESTAMP"));
  });

  it("refuses the epoch and the largest timestamp the header format allows", async () => {
    expect(await verify({}, BODY, 0)).toEqual(fails("STALE_TIMESTAMP"));
    expect(await verify({}, BODY, 999999999999)).toEqual(fails("STALE_TIMESTAMP"));
  });

  it("applies the window across a UTC day boundary", async () => {
    const midnight = Date.parse("2026-12-29T00:00:00.000Z");
    expect((await verify({ nowMs: midnight }, BODY, midnight / 1000 - 300)).ok).toBe(true);
    expect(await verify({ nowMs: midnight }, BODY, midnight / 1000 - 301)).toEqual(fails("STALE_TIMESTAMP"));
  });

  it("checks the window before the signature", async () => {
    expect(
      await verify({ headers: { "X-LendLoop-Signature": `v1=${"0".repeat(64)}` } }, BODY, NOW_S - 301),
    ).toEqual(fails("STALE_TIMESTAMP"));
  });

  it("refuses a timestamp that was changed after signing", async () => {
    expect(await verify({ headers: { "X-LendLoop-Timestamp": String(NOW_S + 1) } })).toEqual(fails("INVALID_SIGNATURE"));
  });

  it("refuses a clock that is not a finite number", async () => {
    for (const nowMs of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await verify({ nowMs })).toEqual(fails("INTERNAL_ERROR"));
    }
  });

  it("refuses to sign a timestamp outside the header format", async () => {
    for (const timestampSeconds of [-1, 1.5, Number.NaN, 1_000_000_000_000]) {
      const result = await signAutomationRequest({
        secret: SECRET,
        timestampSeconds,
        eventId: EVENT_ID,
        method: "POST",
        path: PATH,
        body: BODY,
      });
      expect(result, String(timestampSeconds)).toEqual(fails("INVALID_HEADERS"));
    }
  });
});

describe("a missing or blank webhook secret fails closed without leaking anything", () => {
  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
    ["spaces", "   "],
    ["tabs and line feeds", "\t\n\r"],
  ])("refuses to verify when the secret is %s", async (_name, secret) => {
    const result = await verify({ secret });
    expect(result).toEqual(fails("AUTOMATION_NOT_CONFIGURED"));
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it("refuses to sign when the secret is missing or blank", async () => {
    for (const secret of [undefined, null, "", "  ", "\n"]) {
      const result = await signAutomationRequest({
        secret,
        timestampSeconds: NOW_S,
        eventId: EVENT_ID,
        method: "POST",
        path: PATH,
        body: BODY,
      });
      expect(result).toEqual(fails("AUTOMATION_NOT_CONFIGURED"));
    }
  });

  it("answers AUTOMATION_NOT_CONFIGURED before looking at anything else in the request", async () => {
    const result = await verifyAutomationRequest({
      secret: "  ",
      method: "POST",
      path: PATH,
      headers: headerSource({}),
      rawBody: "x".repeat(MAX_BODY_BYTES + 1),
      nowMs: Number.NaN,
    });
    expect(result).toEqual(fails("AUTOMATION_NOT_CONFIGURED"));
  });

  it("does not put a secret, a signature or a body in any refusal", async () => {
    const signed = await signedParts();
    const signature = signed.headers["X-LendLoop-Signature"];
    const refusals = [
      await verify({ headers: { "X-LendLoop-Signature": `v1=${"0".repeat(64)}` } }),
      await verify({ secret: `${SECRET}x` }),
      await verify({}, BODY, NOW_S - 400),
      await verify({ path: `${PATH}x` }),
      await verifyRaw(`{"eventId":"${EVENT_ID}", "pad":"${PROBE}"}`),
    ];
    for (const refusal of refusals) {
      expect(refusal.ok).toBe(false);
      const text = JSON.stringify(refusal);
      expect(Object.keys(refusal).sort()).toEqual(["code", "ok"]);
      for (const leak of [SECRET, signature, signed.body, PROBE]) expect(text).not.toContain(leak);
    }
  });

  describe("readWebhookSecret reads only the environment", () => {
    it.each([
      ["unset", undefined],
      ["empty", ""],
      ["spaces", "   "],
      ["a tab", "\t"],
    ])("is null when the variable is %s", (_name, value) => {
      vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", value);
      try {
        expect(readWebhookSecret()).toBeNull();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("returns the value when the variable is set", () => {
      vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", SECRET);
      try {
        expect(readWebhookSecret()).toBe(SECRET);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
});

describe("body size limit", () => {
  const prefix = `{"eventId":"${EVENT_ID}","pad":"`;
  const suffix = '"}';
  const bodyOfBytes = (bytes: number) => `${prefix}${"x".repeat(bytes - prefix.length - suffix.length)}${suffix}`;

  it("accepts a canonical body of exactly the limit and refuses one byte more", async () => {
    const atLimit = bodyOfBytes(MAX_BODY_BYTES);
    expect(new TextEncoder().encode(atLimit).length).toBe(MAX_BODY_BYTES);
    expect((await verifyRaw(atLimit)).ok).toBe(true);

    const over = bodyOfBytes(MAX_BODY_BYTES + 1);
    expect(await verifyRaw(over)).toEqual(fails("PAYLOAD_TOO_LARGE"));
  });

  it("measures the limit in bytes, for text and for raw bytes", async () => {
    // 8200 two-byte characters are 16400 bytes but only 8200 characters.
    const wide = `${prefix}${"é".repeat(8200)}${suffix}`;
    expect(wide.length).toBeLessThan(MAX_BODY_BYTES);
    expect(await verifyRaw(wide)).toEqual(fails("PAYLOAD_TOO_LARGE"));
    expect(await verifyRaw(new TextEncoder().encode(wide))).toEqual(fails("PAYLOAD_TOO_LARGE"));
  });

  it("refuses an oversize body before it checks the signature", async () => {
    const result = await verifyAutomationRequest({
      secret: SECRET,
      method: "POST",
      path: PATH,
      headers: headerSource({
        "Content-Type": "application/json",
        "X-LendLoop-Timestamp": String(NOW_S),
        "X-LendLoop-Event-Id": EVENT_ID,
        "X-LendLoop-Signature": `v1=${"0".repeat(64)}`,
      }),
      rawBody: bodyOfBytes(MAX_BODY_BYTES + 1),
      nowMs: NOW_MS,
    });
    expect(result).toEqual(fails("PAYLOAD_TOO_LARGE"));
  });

  it("refuses to sign a body over the limit", async () => {
    const result = await signAutomationRequest({
      secret: SECRET,
      timestampSeconds: NOW_S,
      eventId: EVENT_ID,
      method: "POST",
      path: PATH,
      body: { eventId: EVENT_ID, pad: "x".repeat(MAX_BODY_BYTES) },
    });
    expect(result).toEqual(fails("PAYLOAD_TOO_LARGE"));
  });
});

describe("content type", () => {
  it.each([
    ["missing", null],
    ["empty", ""],
    ["plain text", "text/plain"],
    ["text json", "text/json"],
    ["a vendor json type", "application/vnd.api+json"],
    ["a longer subtype", "application/jsonx"],
    ["a form", "application/x-www-form-urlencoded"],
    ["multipart", "multipart/form-data; boundary=x"],
    ["another charset", "application/json; charset=utf-16"],
    ["latin-1", "application/json; charset=iso-8859-1"],
    ["an extra parameter", "application/json; charset=utf-8; version=2"],
    ["a parameter that is not a charset", "application/json; boundary=x"],
    ["a probe value", PROBE],
  ])("answers UNSUPPORTED_MEDIA_TYPE when it is %s", async (_name, value) => {
    const result = await verify({ headers: { "Content-Type": value } });
    expect(result).toEqual(fails("UNSUPPORTED_MEDIA_TYPE"));
    expect(JSON.stringify(result)).not.toContain(PROBE);
  });

  it.each(["application/json", "APPLICATION/JSON", "application/json; charset=utf-8", "application/json;charset=UTF-8"])(
    "accepts %s",
    async (value) => {
      expect((await verify({ headers: { "Content-Type": value } })).ok).toBe(true);
    },
  );
});

describe("body encoding", () => {
  it("refuses bytes that are not valid UTF-8, with a valid signature over the decoded text", async () => {
    const result = await verifyAutomationRequest({
      secret: SECRET,
      method: "POST",
      path: PATH,
      headers: headerSource({
        "Content-Type": "application/json",
        "X-LendLoop-Timestamp": String(NOW_S),
        "X-LendLoop-Event-Id": EVENT_ID,
        "X-LendLoop-Signature": `v1=${"0".repeat(64)}`,
      }),
      rawBody: new Uint8Array([0x7b, 0xc3, 0x28, 0x7d]),
      nowMs: NOW_MS,
    });
    expect(result).toEqual(fails("INVALID_PAYLOAD"));
  });

  it("refuses a body that starts with a byte order mark, even when its signature is valid", async () => {
    const canonical = JSON.stringify(Object.fromEntries(Object.entries(BODY).sort(([a], [b]) => (a < b ? -1 : 1))));
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(canonical)]);
    expect(await verifyRaw(bytes)).toEqual(fails("INVALID_PAYLOAD"));
    expect(await verifyRaw(`﻿${canonical}`)).toEqual(fails("INVALID_PAYLOAD"));
    // The same text without the mark is accepted, so the mark is the only defect.
    expect((await verifyRaw(canonical)).ok).toBe(true);
  });

  it.each([
    ["extra whitespace", JSON.stringify(BODY, null, 1)],
    ["keys out of order", JSON.stringify(BODY)],
    ["a float", `{"errorCode":"TIMEOUT","eventId":"${EVENT_ID}","failureClass":"transient","idempotencyKey":"k1","schemaVersion":1.0}`],
    ["negative zero", `{"eventId":"${EVENT_ID}","n":-0}`],
    ["a number past the safe range", `{"eventId":"${EVENT_ID}","n":9007199254740992}`],
    ["a duplicate key", `{"eventId":"${EVENT_ID}","eventId":"${EVENT_ID}"}`],
    ["a lone surrogate escape", `{"eventId":"${EVENT_ID}","s":"\\ud800"}`],
    ["text that is not JSON", "hello"],
    ["an empty body", ""],
  ])("answers INVALID_PAYLOAD for a signed body with %s", async (_name, text) => {
    expect(await verifyRaw(text)).toEqual(fails("INVALID_PAYLOAD"));
  });
});
