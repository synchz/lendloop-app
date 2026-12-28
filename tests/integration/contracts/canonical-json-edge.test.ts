import { describe, expect, it } from "vitest";

import { canonicalizeJson, parseCanonicalJson } from "../../../convex/domain/canonicalJson";

/*
 * Canonical JSON v1: extra negative and boundary cases (REQ-023-AC2/AC3,
 * REQ-025-AC2). Pure functions, fixed inputs, no clock and no credentials.
 */

const REFUSED = { ok: false, code: "INVALID_PAYLOAD" };
const accepted = (value: string) => ({ ok: true, value });

const FACE = "\u{1F600}"; // outside the basic plane
const FFFF = "￿";
const BOM = "﻿";

describe("nested key ordering is by Unicode code point at every level", () => {
  it("sorts an astral key after U+FFFF and after every basic-plane key, in nested objects", () => {
    const value = { outer: { [FACE]: 1, [FFFF]: 2, z: 3, a: 4 }, "!": [{ b: 1, [FACE]: 2, a: 3 }] };
    expect(canonicalizeJson(value)).toEqual(
      accepted(`{"!":[{"a":3,"b":1,"${FACE}":2}],"outer":{"a":4,"z":3,"${FFFF}":2,"${FACE}":1}}`),
    );
  });

  it("orders upper case before lower case, digits before letters and a prefix before its extension", () => {
    expect(canonicalizeJson({ b: 1, B: 2, "10": 3, "2": 4, a: 5, ab: 6, "": 7 })).toEqual(
      accepted('{"":7,"10":3,"2":4,"B":2,"a":5,"ab":6,"b":1}'),
    );
  });

  it("keeps array order and gives equal text whatever the insertion order of nested keys", () => {
    const one = canonicalizeJson({ list: [{ y: 1, x: 2 }, { b: 1, a: 2 }], k: { n: { z: 1, a: 2 } } });
    const two = canonicalizeJson({ k: { n: { a: 2, z: 1 } }, list: [{ x: 2, y: 1 }, { a: 2, b: 1 }] });
    expect(one).toEqual(two);
    expect(one).toEqual(accepted('{"k":{"n":{"a":2,"z":1}},"list":[{"x":2,"y":1},{"a":2,"b":1}]}'));
    expect(canonicalizeJson([3, 1, 2])).toEqual(accepted("[3,1,2]"));
  });

  it("sorts keys by their NFC form, not their written form", () => {
    // "e" + combining acute is U+00E9 after NFC, which sorts after "z".
    expect(canonicalizeJson({ z: 1, "é": 2 })).toEqual(accepted('{"z":1,"é":2}'));
  });
});

describe("NFC normalization", () => {
  it.each([
    ["a combining accent", "é", "é"],
    ["an angstrom sign", "Å", "Å"],
    ["a Hangul syllable written as jamo", "한", "한"],
    ["a text that is already NFC", "café", "café"],
  ])("normalizes a value holding %s", (_name, input, expected) => {
    expect(canonicalizeJson({ k: input })).toEqual(accepted(`{"k":"${expected}"}`));
    expect(canonicalizeJson([input])).toEqual(accepted(`["${expected}"]`));
  });

  it("normalizes a key and refuses two keys that are equal after normalization", () => {
    expect(canonicalizeJson({ "é": 1 })).toEqual(accepted('{"é":1}'));
    expect(canonicalizeJson({ "é": 1, "é": 2 })).toEqual(REFUSED);
    expect(canonicalizeJson({ n: { "Å": 1, "Å": 2 } })).toEqual(REFUSED);
  });

  it("gives decomposed and composed input the same bytes", () => {
    expect(canonicalizeJson({ name: "Café" })).toEqual(canonicalizeJson({ name: "Café" }));
  });

  it("refuses received text that is not NFC, in a value and in a key", () => {
    expect(parseCanonicalJson('{"a":"é"}')).toEqual(REFUSED);
    expect(parseCanonicalJson('{"é":1}')).toEqual(REFUSED);
    expect(parseCanonicalJson('{"a":"é"}')).toEqual({ ok: true, value: { a: "é" } });
  });
});

describe("lone surrogates are refused wherever they appear", () => {
  it.each([
    ["a lone high surrogate", "\ud800"],
    ["a lone low surrogate", "\udc00"],
    ["the highest lone high surrogate", "\udbff"],
    ["the highest lone low surrogate", "\udfff"],
    ["a high surrogate at the end of a text", "ab\ud83d"],
    ["a high surrogate before an ordinary character", "\ud83dx"],
    ["a reversed pair", "\udc00\ud800"],
    ["two high surrogates in a row", "\ud800\ud800"],
    ["a low surrogate after a complete pair", `${FACE}\udc00`],
  ])("refuses %s as a value, an array element, a nested value and a key", (_name, text) => {
    expect(canonicalizeJson(text)).toEqual(REFUSED);
    expect(canonicalizeJson([text])).toEqual(REFUSED);
    expect(canonicalizeJson({ a: { b: [text] } })).toEqual(REFUSED);
    expect(canonicalizeJson({ [text]: 1 })).toEqual(REFUSED);
    expect(canonicalizeJson({ a: { [text]: 1 } })).toEqual(REFUSED);
  });

  it("accepts a complete pair, including at the edges of the text", () => {
    expect(canonicalizeJson(FACE)).toEqual(accepted(`"${FACE}"`));
    expect(canonicalizeJson(`a${FACE}b${FACE}`)).toEqual(accepted(`"a${FACE}b${FACE}"`));
    expect(canonicalizeJson({ [FACE]: FACE })).toEqual(accepted(`{"${FACE}":"${FACE}"}`));
  });

  it("refuses a lone surrogate that arrives escaped in received text", () => {
    expect(parseCanonicalJson('"\\ud800"')).toEqual(REFUSED);
    expect(parseCanonicalJson('{"a":"\\udc00"}')).toEqual(REFUSED);
    expect(parseCanonicalJson('{"\\ud800":1}')).toEqual(REFUSED);
  });
});

describe("negative zero, fractions and non-finite numbers are refused at any depth", () => {
  it.each([
    ["negative zero", -0],
    ["a small fraction", 0.5],
    ["a fraction just above an integer", 1.0000000000000002],
    ["a tiny float", 1e-7],
    ["the smallest positive float", Number.MIN_VALUE],
    ["the largest float", Number.MAX_VALUE],
    ["epsilon", Number.EPSILON],
    ["an integer-valued float beyond the safe range", 1e21],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
  ])("refuses %s as a value, an element and a nested member", (_name, number) => {
    expect(canonicalizeJson(number)).toEqual(REFUSED);
    expect(canonicalizeJson([number])).toEqual(REFUSED);
    expect(canonicalizeJson({ a: { b: [{ c: number }] } })).toEqual(REFUSED);
  });

  it("writes positive zero as 0 and keeps it apart from negative zero", () => {
    expect(canonicalizeJson(0)).toEqual(accepted("0"));
    expect(canonicalizeJson(0 * 1)).toEqual(accepted("0"));
    expect(canonicalizeJson(-0)).toEqual(REFUSED);
    expect(canonicalizeJson(0 * -1)).toEqual(REFUSED);
  });

  it("refuses received text that spells a number another way", () => {
    for (const raw of ["-0", "[-0]", '{"a":-0}', '{"a":-0.0}', "1.0", "1e2", "1E2", "1e+2", "0.5", "[1.5]", "1e400", "-1e400"]) {
      expect(parseCanonicalJson(raw), raw).toEqual(REFUSED);
    }
  });
});

describe("integer boundary: +/-(2^53 - 1) is accepted and +/-2^53 is refused", () => {
  it("accepts both safe extremes, alone and nested", () => {
    expect(canonicalizeJson(2 ** 53 - 1)).toEqual(accepted("9007199254740991"));
    expect(canonicalizeJson(-(2 ** 53 - 1))).toEqual(accepted("-9007199254740991"));
    expect(canonicalizeJson({ a: [2 ** 53 - 1, -(2 ** 53 - 1)] })).toEqual(accepted('{"a":[9007199254740991,-9007199254740991]}'));
  });

  it.each([
    ["2^53", 2 ** 53],
    ["-2^53", -(2 ** 53)],
    ["2^53 + 2", 2 ** 53 + 2],
    ["-(2^53 + 2)", -(2 ** 53 + 2)],
  ])("refuses %s alone and nested", (_name, number) => {
    expect(canonicalizeJson(number)).toEqual(REFUSED);
    expect(canonicalizeJson({ a: [number] })).toEqual(REFUSED);
  });

  it("accepts the safe extremes as received text and refuses the next integers, however they are spelled", () => {
    expect(parseCanonicalJson("9007199254740991")).toEqual({ ok: true, value: 9007199254740991 });
    expect(parseCanonicalJson("-9007199254740991")).toEqual({ ok: true, value: -9007199254740991 });
    // 2^53 + 1 is not representable: it parses to 2^53, which has no canonical form.
    for (const raw of ["9007199254740992", "9007199254740993", "-9007199254740992", "-9007199254740993", '{"a":9007199254740992}']) {
      expect(parseCanonicalJson(raw), raw).toEqual(REFUSED);
    }
  });
});

describe("a byte order mark is refused", () => {
  it("refuses received text that starts with a BOM, however valid the rest is", () => {
    expect(parseCanonicalJson(`${BOM}{}`)).toEqual(REFUSED);
    expect(parseCanonicalJson(`${BOM}{"a":1}`)).toEqual(REFUSED);
    expect(parseCanonicalJson(`${BOM}[]`)).toEqual(REFUSED);
    expect(parseCanonicalJson(`${BOM}${BOM}{}`)).toEqual(REFUSED);
  });

  it("never starts canonical output with a BOM, even for a value that holds one", () => {
    const withBom = canonicalizeJson({ k: `${BOM}x` });
    expect(withBom.ok && withBom.value.startsWith(BOM)).toBe(false);
    const alone = canonicalizeJson(BOM);
    expect(alone).toEqual(accepted(`"${BOM}"`));
    expect(alone.ok && alone.value.startsWith(BOM)).toBe(false);
  });

  it("refuses a BOM that follows the text as well", () => {
    expect(parseCanonicalJson(`{}${BOM}`)).toEqual(REFUSED);
  });
});

describe("received text must already be canonical", () => {
  it.each([
    ["duplicate keys", '{"a":1,"a":2}'],
    ["keys out of order", '{"b":1,"a":2}'],
    ["an astral key before U+FFFF", `{"${FACE}":1,"${FFFF}":2}`],
    ["an upper case escape of a control character", '{"a":"\\u001F"}'],
    ["an escaped ordinary letter", '{"a":"\\u0041"}'],
    ["an escaped slash", '{"a":"\\/"}'],
    ["a raw line feed inside a string", '{"a":"x\ny"}'],
    ["a space after a colon", '{"a": 1}'],
    ["a space after a comma", '{"a":1, "b":2}'],
    ["a trailing newline", '{"a":1}\n'],
    ["a leading space", ' {"a":1}'],
    ["a trailing comma", '{"a":1,}'],
    ["a leading zero", '{"a":01}'],
    ["an empty text", ""],
    ["a single quote", "{'a':1}"],
    ["undefined", "undefined"],
    ["two documents", "{}{}"],
  ])("refuses %s", (_name, raw) => {
    expect(parseCanonicalJson(raw)).toEqual(REFUSED);
  });

  it.each([
    ["a control character in lower case escape", '{"a":"\\u001f"}'],
    ["the short escapes", '{"a":"\\b\\f\\n\\r\\t"}'],
    ["an escaped quote and backslash", '{"a":"\\"\\\\"}'],
    ["an unescaped slash, DEL and line separator", `{"a":"/\u007f "}`],
    ["an astral key after U+FFFF", `{"${FFFF}":2,"${FACE}":1}`],
    ["nested empties", '{"a":{},"b":[]}'],
    ["null and booleans", '{"a":null,"b":false,"c":true}'],
  ])("accepts %s", (_name, raw) => {
    const parsed = parseCanonicalJson(raw);
    expect(parsed.ok).toBe(true);
    // And it is a fixed point: canonicalizing the parsed value gives the same text.
    expect(parsed.ok && canonicalizeJson(parsed.value)).toEqual(accepted(raw));
  });

  it("does not echo the refused text", () => {
    const probe = "probe-value-that-must-not-be-echoed";
    const result = parseCanonicalJson(`{"b":"${probe}","a":1}`);
    expect(result).toEqual(REFUSED);
    expect(JSON.stringify(result)).not.toContain(probe);
  });
});
