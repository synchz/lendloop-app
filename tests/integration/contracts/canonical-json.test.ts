import { createHash, createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalizeJson, compareCodePoints, parseCanonicalJson } from "../../../convex/domain/canonicalJson";
import { hmacSha256Hex, sha256Hex, signAutomationRequest } from "../../../convex/lib/signatures";
import vectors from "./golden-vectors.json";
import { defineVectorSuite } from "./shared-vector-suite";

/*
 * Node runtime (the runtime of the n8n service and of local tools). The same
 * golden vectors run again in the Convex-like edge runtime in tests/automation.
 * REQ-025-AC1/AC2, REQ-023-AC2/AC3.
 */

defineVectorSuite("node");

const REFUSED = { ok: false, code: "INVALID_PAYLOAD" };

describe("node: values that have no canonical form", () => {
  class Point {
    x = 1;
  }

  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;

  let deep: unknown = 1;
  for (let level = 0; level < 40; level += 1) deep = [deep];

  const sparse: unknown[] = [1, 2, 3];
  delete sparse[1];

  const accessor = {};
  Object.defineProperty(accessor, "a", { get: () => 1, enumerable: true });

  const hidden = {};
  Object.defineProperty(hidden, "a", { value: 1, enumerable: false });

  it.each([
    ["undefined", undefined],
    ["a function", () => 1],
    ["a symbol", Symbol("x")],
    ["a bigint", BigInt(1)],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["negative zero", -0],
    ["a fraction", 0.5],
    ["a number above the safe range", 2 ** 53],
    ["a number below the safe range", -(2 ** 53)],
    ["an undefined member", { a: undefined }],
    ["an undefined array element", [undefined]],
    ["a sparse array", sparse],
    ["a Date", new Date(0)],
    ["a Map", new Map()],
    ["a class instance", new Point()],
    ["a symbol key", { [Symbol("k")]: 1 }],
    ["an accessor property", accessor],
    ["a non-enumerable property", hidden],
    ["a cycle", cyclic],
    ["nesting deeper than 32 levels", deep],
    ["a lone surrogate", "\ud800"],
    ["a lone surrogate key", { "\udc00": 1 }],
  ])("refuses %s", (_name, value) => {
    expect(canonicalizeJson(value)).toEqual(REFUSED);
  });

  it("accepts the integer boundaries and refuses the next integer", () => {
    expect(canonicalizeJson(Number.MAX_SAFE_INTEGER)).toEqual({ ok: true, value: "9007199254740991" });
    expect(canonicalizeJson(Number.MIN_SAFE_INTEGER)).toEqual({ ok: true, value: "-9007199254740991" });
    expect(canonicalizeJson(Number.MAX_SAFE_INTEGER + 1)).toEqual(REFUSED);
    expect(canonicalizeJson(Number.MIN_SAFE_INTEGER - 1)).toEqual(REFUSED);
    expect(canonicalizeJson(0)).toEqual({ ok: true, value: "0" });
  });

  it("writes integers with no plus sign, leading zero, point or exponent", () => {
    for (const n of [0, 7, 100, 1000000, 123456789012345, -42]) {
      expect(canonicalizeJson(n)).toEqual({ ok: true, value: String(n) });
      expect(String(n)).toMatch(/^-?(0|[1-9][0-9]*)$/);
    }
  });

  it("accepts null-prototype objects and nesting up to 32 levels", () => {
    const bare = Object.create(null) as Record<string, unknown>;
    bare.b = 1;
    bare.a = 2;
    expect(canonicalizeJson(bare)).toEqual({ ok: true, value: '{"a":2,"b":1}' });

    let ok: unknown = 1;
    for (let level = 0; level < 32; level += 1) ok = [ok];
    expect(canonicalizeJson(ok).ok).toBe(true);
  });

  it("does not change the value it is given", () => {
    const value = { b: { d: 1, c: 2 }, a: [3, 2, 1] };
    const copy = JSON.stringify(value);
    canonicalizeJson(value);
    expect(JSON.stringify(value)).toBe(copy);
  });

  it("gives the same text for the same data however the keys were inserted", () => {
    const one = canonicalizeJson({ a: 1, b: { x: 1, y: 2 }, c: [1, 2] });
    const two = canonicalizeJson({ c: [1, 2], b: { y: 2, x: 1 }, a: 1 });
    expect(one).toEqual(two);
  });
});

describe("node: code point ordering", () => {
  it("orders by code point, so an astral character sorts after U+FFFF", () => {
    const astral = "\u{1F600}";
    const high = "￿";
    expect(astral < high).toBe(true); // UTF-16 order puts the astral character first ...
    expect(compareCodePoints(astral, high)).toBe(1); // ... code point order does not.
    expect(compareCodePoints(high, astral)).toBe(-1);
    expect(compareCodePoints("a", "a")).toBe(0);
    expect(compareCodePoints("a", "ab")).toBe(-1);
    expect(compareCodePoints("ab", "a")).toBe(1);
    expect(compareCodePoints("", "a")).toBe(-1);
    expect(compareCodePoints("B", "a")).toBe(-1);
  });
});

describe("node: parseCanonicalJson", () => {
  it("returns the parsed value of canonical text", () => {
    expect(parseCanonicalJson('{"a":[1,2],"b":null}')).toEqual({ ok: true, value: { a: [1, 2], b: null } });
  });

  it("refuses text that is canonical except for one thing, without echoing it", () => {
    for (const raw of ['{"a":1} ', ' {"a":1}', '{"a":01}', '{"a":+1}', '{"a":1.}', "{'a':1}", '{"a":NaN}']) {
      expect(parseCanonicalJson(raw)).toEqual(REFUSED);
    }
  });
});

describe("node: independent reference implementation (node:crypto)", () => {
  it("agrees with the Web Crypto digest and HMAC on varied input", async () => {
    const secret = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    for (const text of ["", "abc", "café", "\u{1F6E0} tool", "a\nb", "x".repeat(10_000)]) {
      expect(await sha256Hex(text)).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
      expect(await hmacSha256Hex(secret, text)).toBe(createHmac("sha256", secret).update(text, "utf8").digest("hex"));
    }
  });

  it("signs every golden message the way the reference implementation does", async () => {
    const secret = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    for (const vector of vectors.messages) {
      const signed = await signAutomationRequest({
        secret,
        timestampSeconds: Number(vector.timestamp),
        eventId: vector.eventId,
        method: vector.method,
        path: vector.path,
        body: vector.body,
      });
      if (!signed.ok) throw new Error(`signing refused: ${signed.code}`);
      const reference = createHmac("sha256", secret).update(vector.message, "utf8").digest("hex");
      expect(signed.value.headers["X-LendLoop-Signature"]).toBe(`v1=${reference}`);
      expect(signed.value.headers["X-LendLoop-Signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
    }
  });

  it("uses a clock value inside the 2026 test day for the golden timestamp", () => {
    expect(Number(vectors.messages[0].timestamp) * 1000).toBe(Date.parse("2026-12-28T12:00:00.000Z"));
  });
});
