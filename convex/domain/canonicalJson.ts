/*
 * Canonical JSON, version 1. Pure functions: no framework imports, no clock and
 * no randomness, so every byte is reproducible in Convex, Node and n8n.
 *
 * Both sides of the signed automation contract sign and verify this exact text.
 *
 * Rules:
 * - UTF-8 text with no byte order mark and no insignificant whitespace.
 * - Object keys are sorted by Unicode code point (not by UTF-16 unit) at every
 *   level. Arrays keep their order.
 * - Strings (values and keys) must be well-formed Unicode: a lone surrogate is
 *   refused. They are normalized to NFC before they are written. Two keys that
 *   become equal after normalization are refused.
 * - String escaping is the one of RFC 8785: `"` and `\` and the control characters
 *   below U+0020 are escaped (`\b \f \n \r \t`, others as lower case `\u00xx`);
 *   everything else, including `/`, DEL, U+2028 and non-ASCII text, is written
 *   as it is.
 * - Booleans and null are the JSON literals.
 * - Numbers are safe integers only, from -(2^53 - 1) to 2^53 - 1, written as
 *   base-10 digits with no plus sign, no leading zero (except 0 itself), no
 *   decimal point and no exponent. Fractions, NaN, the infinities and negative
 *   zero are refused.
 * - undefined, functions, symbols, bigints and any object that is not a plain
 *   object (class instances, Date, Map, ...) are refused, as are accessor
 *   properties and symbol keys.
 *
 * A receiver also requires the text it was sent to be canonical already
 * (parseCanonicalJson), so the signed bytes are the delivered bytes and a parser
 * difference (duplicate keys, number spelling, escapes) cannot change what was
 * signed.
 */
import { fail, ok, type Result } from "./errors";

export const CANONICAL_JSON_MAX_DEPTH = 32;

function isWellFormed(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** Orders two strings by Unicode code point. */
export function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a.codePointAt(i) ?? 0;
    const right = b.codePointAt(j) ?? 0;
    if (left !== right) return left < right ? -1 : 1;
    i += left > 0xffff ? 2 : 1;
    j += right > 0xffff ? 2 : 1;
  }
  if (i >= a.length && j >= b.length) return 0;
  return i >= a.length ? -1 : 1;
}

function serializeString(value: string): string | null {
  if (!isWellFormed(value)) return null;
  return JSON.stringify(value.normalize("NFC"));
}

function serializeNumber(value: number): string | null {
  if (!Number.isSafeInteger(value) || Object.is(value, -0)) return null;
  return String(value);
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function serializeArray(value: unknown[], depth: number): string | null {
  const parts: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) return null;
    const part = serialize(value[index], depth + 1);
    if (part === null) return null;
    parts.push(part);
  }
  return `[${parts.join(",")}]`;
}

function serializeObject(value: object, depth: number): string | null {
  if (!isPlainObject(value)) return null;
  const entries: Array<{ key: string; text: string }> = [];
  const seen = new Set<string>();
  for (const rawKey of Reflect.ownKeys(value)) {
    if (typeof rawKey !== "string") return null;
    const descriptor = Object.getOwnPropertyDescriptor(value, rawKey);
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) return null;
    if (!isWellFormed(rawKey)) return null;
    const key = rawKey.normalize("NFC");
    if (seen.has(key)) return null;
    seen.add(key);
    const text = serialize(descriptor.value, depth + 1);
    if (text === null) return null;
    entries.push({ key, text });
  }
  entries.sort((a, b) => compareCodePoints(a.key, b.key));
  return `{${entries.map((entry) => `${JSON.stringify(entry.key)}:${entry.text}`).join(",")}}`;
}

function serialize(value: unknown, depth: number): string | null {
  if (depth > CANONICAL_JSON_MAX_DEPTH) return null;
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      return serializeNumber(value);
    case "string":
      return serializeString(value);
    case "object":
      return Array.isArray(value) ? serializeArray(value, depth) : serializeObject(value, depth);
    default:
      // undefined, function, symbol, bigint
      return null;
  }
}

/** The canonical text of a value, or INVALID_PAYLOAD when it has none. */
export function canonicalizeJson(value: unknown): Result<string> {
  const text = serialize(value, 0);
  return text === null ? fail("INVALID_PAYLOAD") : ok(text);
}

/*
 * Parses text that must already be canonical. Text that is not valid JSON, or
 * that parses but is not byte-for-byte its own canonical form (extra
 * whitespace, unsorted or duplicate keys, 1.0, 1e2, escaped characters that
 * canonical form writes literally, non-NFC strings), is refused.
 */
export function parseCanonicalJson(text: string): Result<unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail("INVALID_PAYLOAD");
  }
  const canonical = canonicalizeJson(parsed);
  if (!canonical.ok || canonical.value !== text) return fail("INVALID_PAYLOAD");
  return ok(parsed);
}
