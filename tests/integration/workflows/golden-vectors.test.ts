import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalizeJson } from "../../../convex/domain/canonicalJson";
import { hmacSha256Hex, signAutomationRequest } from "../../../convex/lib/signatures";
import vectors from "../contracts/golden-vectors.json";
import { NOTIFY_FILE, codeOf, loadShared, loadWorkflow, randomSecret } from "./support";

/*
 * The canonical JSON and the HMAC that the workflow Code nodes run, taken from the
 * export itself, must pass the same golden vectors as the Convex implementation
 * (docs/automation-contract.md). REQ-025-AC1, REQ-025-AC2, REQ-025-AC3.
 */

const shared = loadShared(codeOf(loadWorkflow(NOTIFY_FILE), "Verify request"));

describe("canonical JSON in the Code nodes: golden vectors", () => {
  it.each(vectors.canonicalJson.valid)("canonical form: $name", ({ inputJson, canonical }) => {
    expect(shared.canonical(JSON.parse(inputJson))).toBe(canonical);
    expect(shared.parseCanonical(canonical)).toMatchObject({ ok: true });
  });

  it.each(vectors.canonicalJson.invalid)("no canonical form: $name", ({ inputJson }) => {
    expect(shared.canonical(JSON.parse(inputJson))).toBeNull();
  });

  it.each(vectors.canonicalJson.nonCanonicalRaw)("refused as received text: $name", ({ raw }) => {
    expect(shared.parseCanonical(raw).ok).toBe(false);
  });
});

describe("canonical JSON in the Code nodes: agreement with the Convex implementation", () => {
  const long = "x".repeat(300);
  const cases: Array<[string, unknown]> = [
    ["nested objects and arrays", { z: [1, { b: 2, a: [true, null, "s"] }], a: {} }],
    ["code point order against UTF-16 order", { "\u{1F600}": 1, "": 2, a: 3, A: 4, "": 5 }],
    ["NFC values and keys", { "é": "é", "éx": "Å" }],
    ["escapes", { s: 'q"b\\n\n\r\t\b\f\u0000\u001f\u007f /' }],
    ["integers", [0, -1, 1, 9007199254740991, -9007199254740991]],
    ["long string", { long }],
    ["empty containers", { a: [], b: {}, c: "" }],
    ["fraction", { n: 0.5 }],
    ["negative zero", { n: -0 }],
    ["too large integer", { n: 9007199254740992 }],
    ["not a number", { n: Number.NaN }],
    ["infinity", [Number.POSITIVE_INFINITY]],
    ["undefined member", { a: undefined }],
    ["function", { a: () => 1 }],
    ["bigint", { a: BigInt(1) }],
    ["lone surrogate", { a: "\ud800" }],
    ["date object", { a: new Date(0) }],
    ["map object", { a: new Map() }],
    ["class instance", { a: new (class Box {})() }],
    ["null prototype object", Object.assign(Object.create(null) as object, { b: 1, a: 2 })],
    ["sparse array", [1, , 3]],
    ["symbol key", { [Symbol("k")]: 1 }],
  ];

  it.each(cases)("%s", (_name, value) => {
    const expected = canonicalizeJson(value);
    expect(shared.canonical(value)).toBe(expected.ok ? expected.value : null);
  });

  it("refuses nesting deeper than 32 levels exactly like Convex", () => {
    const build = (depth: number): unknown => (depth === 0 ? 1 : [build(depth - 1)]);
    for (const depth of [31, 32, 33]) {
      const expected = canonicalizeJson(build(depth));
      expect(shared.canonical(build(depth))).toBe(expected.ok ? expected.value : null);
    }
  });
});

describe("HMAC in the Code nodes", () => {
  it.each(vectors.primitives.hmacSha256)("HMAC-SHA-256, $name", ({ key, message, hex }) => {
    expect(shared.hmacRaw(key, message)).toBe(hex);
  });

  it.each(vectors.messages)("signed message and signature, $name", async ({ timestamp, eventId, method, path, body, canonicalBody, message }) => {
    const secret = randomSecret();
    expect(shared.canonical(body)).toBe(canonicalBody);
    const signature = shared.hmacHex(secret, timestamp, eventId, method, path, canonicalBody);
    expect(signature).toBe(createHmac("sha256", secret).update(message, "utf8").digest("hex"));
    expect(signature).toBe(await hmacSha256Hex(secret, message));

    const signed = await signAutomationRequest({
      secret,
      timestampSeconds: Number(timestamp),
      eventId,
      method,
      path,
      body,
    });
    if (!signed.ok) throw new Error(`signing refused: ${signed.code}`);
    expect(signed.value.headers["X-LendLoop-Signature"]).toBe(`v1=${signature}`);
  });

  it("changing any signed part changes the signature", () => {
    const secret = randomSecret();
    const [vector] = vectors.messages;
    const base = shared.hmacHex(secret, vector.timestamp, vector.eventId, "POST", vector.path, vector.canonicalBody);
    expect(shared.hmacHex(secret, "1798459201", vector.eventId, "POST", vector.path, vector.canonicalBody)).not.toBe(base);
    expect(shared.hmacHex(secret, vector.timestamp, "evt_other", "POST", vector.path, vector.canonicalBody)).not.toBe(base);
    expect(shared.hmacHex(secret, vector.timestamp, vector.eventId, "PUT", vector.path, vector.canonicalBody)).not.toBe(base);
    expect(shared.hmacHex(secret, vector.timestamp, vector.eventId, "POST", `${vector.path}x`, vector.canonicalBody)).not.toBe(base);
    expect(shared.hmacHex(secret, vector.timestamp, vector.eventId, "POST", vector.path, `${vector.canonicalBody} `)).not.toBe(base);
    expect(shared.hmacHex(randomSecret(), vector.timestamp, vector.eventId, "POST", vector.path, vector.canonicalBody)).not.toBe(base);
  });
});

describe("retry classification and ids in the Code nodes", () => {
  it("retries network errors, timeouts, 429 and retryable 5xx only", () => {
    for (const status of [0, 429, 500, 502, 503, 504]) expect(shared.classify(status)).toBe("retry");
    for (const status of [200, 201, 204, 299]) expect(shared.classify(status)).toBe("ok");
  });

  it("never retries a 4xx, including the 409 conflicts", () => {
    for (let status = 400; status < 500; status += 1) {
      if (status !== 429) expect(shared.classify(status)).toBe("final");
    }
    expect(shared.classify(409)).toBe("final");
  });

  it("treats other statuses as final", () => {
    for (const status of [100, 301, 302, 304, 501, 505, 511, 599]) expect(shared.classify(status)).toBe("final");
  });

  it("accepts the ids the contract accepts", () => {
    expect(shared.isSafeId("evt_borrow_request_created_k17abc")).toBe(true);
    expect(shared.isSafeId("a".repeat(128))).toBe(true);
    for (const bad of ["", "a".repeat(129), "a b", "a:b", "a.b", "é", "a\nb", 1, null, undefined]) {
      expect(shared.isSafeId(bad)).toBe(false);
    }
  });
});

describe("configuration read by the Code nodes", () => {
  const code = codeOf(loadWorkflow(NOTIFY_FILE), "Verify request");

  it("accepts a secret of 32 bytes and refuses 31, blank and missing", () => {
    expect(loadShared(code, { LENDLOOP_WEBHOOK_SECRET: "a".repeat(32) }).readSecret()).toBe("a".repeat(32));
    expect(loadShared(code, { LENDLOOP_WEBHOOK_SECRET: "a".repeat(31) }).readSecret()).toBeNull();
    expect(loadShared(code, { LENDLOOP_WEBHOOK_SECRET: " ".repeat(40) }).readSecret()).toBeNull();
    expect(loadShared(code, {}).readSecret()).toBeNull();
    // 16 characters of 2 bytes each are 32 bytes.
    expect(loadShared(code, { LENDLOOP_WEBHOOK_SECRET: "é".repeat(16) }).readSecret()).not.toBeNull();
  });

  it("accepts https and loopback http addresses with no path, credentials or query", () => {
    const url = (value: string) => loadShared(code, { LENDLOOP_CONVEX_SITE_URL: value }).baseUrl();
    expect(url("https://deployment-name.example")).toBe("https://deployment-name.example");
    expect(url("https://deployment-name.example/")).toBe("https://deployment-name.example");
    expect(url("HTTPS://Deployment-Name.example")).toBe("https://Deployment-Name.example");
    expect(url("http://localhost:3211")).toBe("http://localhost:3211");
    expect(url("http://127.0.0.1:3211")).toBe("http://127.0.0.1:3211");
    expect(url("http://[::1]:3211")).toBe("http://[::1]:3211");
    for (const bad of [
      "http://convex.example",
      "http://10.0.0.5",
      "ftp://convex.example",
      "https://user:pass@convex.example",
      "https://convex.example/path",
      "https://convex.example?x=1",
      "convex.example",
      "",
    ]) {
      expect(url(bad)).toBeNull();
    }
    expect(loadShared(code, {}).baseUrl()).toBeNull();
  });
});
