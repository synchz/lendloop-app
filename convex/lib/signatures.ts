import {
  AUTOMATION_HEADER_NAMES,
  MAX_BODY_BYTES,
  SIGNATURE_PREFIX,
  TIMESTAMP_SKEW_SECONDS,
  isSafeEventId,
} from "../domain/automationContract";
import { canonicalizeJson, parseCanonicalJson } from "../domain/canonicalJson";
import { fail, ok, type Result } from "../domain/errors";

/*
 * Signed requests for the automation contract, version 1 (both directions).
 *
 * Signed message, joined with line feeds:
 *
 *   v1 \n <TIMESTAMP> \n <EVENT_ID> \n <UPPERCASE METHOD> \n <EXACT PATH> \n <CANONICAL JSON BODY>
 *
 * Signature: `v1=` followed by the 64 lower case hex characters of
 * HMAC-SHA-256 over that message. Headers: Content-Type (application/json,
 * optionally with charset=utf-8), X-LendLoop-Timestamp (Unix seconds),
 * X-LendLoop-Event-Id and X-LendLoop-Signature.
 *
 * Only the Web Crypto API is used (crypto.subtle), so the same code runs in the
 * Convex runtime and in Node. The secret is read only from the environment
 * variable LENDLOOP_WEBHOOK_SECRET (readWebhookSecret); with it unset, blank or
 * shorter than 32 bytes in UTF-8 every request is refused, signed or verified
 * (AUTOMATION_NOT_CONFIGURED). Nothing here logs, and no
 * result carries a secret, a signature, a body or the rejected value: failures are
 * stable codes only.
 *
 * verifyAutomationRequest checks, in this order and before any side effect:
 * the secret, the media type, the body size, the header formats and signature
 * version, the body encoding, the timestamp window (plus or minus 300 seconds),
 * the signature (constant time), the canonical form of the body and finally that
 * the body's eventId equals the header.
 */

const encoder = new TextEncoder();

const TIMESTAMP_PATTERN = /^(0|[1-9][0-9]{0,11})$/;
const SIGNATURE_PATTERN = /^v1=[0-9a-f]{64}$/;
const SIGNATURE_VERSION_PATTERN = /^v([0-9]+)=/;
const METHOD_PATTERN = /^[A-Z]{3,10}$/;
const PATH_PATTERN = /^\/[\x21-\x7E]*$/;

// A Uint8Array that is backed by a plain ArrayBuffer, as Web Crypto expects.
function utf8(text: string): Uint8Array<ArrayBuffer> {
  const encoded = encoder.encode(text);
  const bytes = new Uint8Array(new ArrayBuffer(encoded.length));
  bytes.set(encoded);
  return bytes;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** SHA-256 of the UTF-8 text, as 64 lower case hex characters. */
export async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", utf8(text)));
}

/** HMAC-SHA-256 of the UTF-8 message under the UTF-8 secret, as 64 lower case hex characters. */
export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return toHex(await crypto.subtle.sign("HMAC", key, utf8(message)));
}

/** Compares two strings without stopping at the first difference. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

// The shortest signing secret accepted, in UTF-8 bytes (not characters).
export const MIN_SECRET_BYTES = 32;

function isUsableSecret(secret: string | null | undefined): secret is string {
  return typeof secret === "string" && secret.trim() !== "" && encoder.encode(secret).length >= MIN_SECRET_BYTES;
}

/**
 * The shared signing secret, from the environment only. Null when it is unset,
 * blank or shorter than 32 bytes in UTF-8, which makes every automation request
 * fail closed (the same secret signs requests in both directions).
 */
export function readWebhookSecret(): string | null {
  const value = process.env.LENDLOOP_WEBHOOK_SECRET;
  return isUsableSecret(value) ? value : null;
}

/** The exact text that is signed. */
export function buildSigningMessage(input: {
  timestamp: string;
  eventId: string;
  method: string;
  path: string;
  canonicalBody: string;
}): string {
  return ["v1", input.timestamp, input.eventId, input.method.toUpperCase(), input.path, input.canonicalBody].join(
    "\n",
  );
}

export type SignedAutomationRequest = {
  headers: Record<string, string>;
  // The canonical JSON text to send as the request body, byte for byte.
  body: string;
};

/*
 * Signs one request (used for Convex to n8n, and by tests for n8n to Convex).
 * The body must be a plain JSON object whose `eventId` equals `eventId`.
 */
export async function signAutomationRequest(input: {
  secret: string | null | undefined;
  timestampSeconds: number;
  eventId: string;
  method: string;
  path: string;
  body: unknown;
}): Promise<Result<SignedAutomationRequest>> {
  const { secret, timestampSeconds, eventId, method, path, body } = input;
  if (!isUsableSecret(secret)) return fail("AUTOMATION_NOT_CONFIGURED");
  if (!Number.isSafeInteger(timestampSeconds) || timestampSeconds < 0 || timestampSeconds > 999999999999) {
    return fail("INVALID_HEADERS");
  }
  if (!isSafeEventId(eventId) || !METHOD_PATTERN.test(method) || !PATH_PATTERN.test(path)) {
    return fail("INVALID_HEADERS");
  }
  const canonical = canonicalizeJson(body);
  if (!canonical.ok) return canonical;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("INVALID_PAYLOAD");
  if ((body as { eventId?: unknown }).eventId !== eventId) return fail("EVENT_ID_MISMATCH");
  if (utf8(canonical.value).length > MAX_BODY_BYTES) return fail("PAYLOAD_TOO_LARGE");

  const timestamp = String(timestampSeconds);
  const signature = await hmacSha256Hex(
    secret,
    buildSigningMessage({ timestamp, eventId, method, path, canonicalBody: canonical.value }),
  );
  return ok({
    headers: {
      [AUTOMATION_HEADER_NAMES.contentType]: "application/json",
      [AUTOMATION_HEADER_NAMES.timestamp]: timestamp,
      [AUTOMATION_HEADER_NAMES.eventId]: eventId,
      [AUTOMATION_HEADER_NAMES.signature]: `${SIGNATURE_PREFIX}${signature}`,
    },
    body: canonical.value,
  });
}

/** Anything with a case-insensitive `get`, such as the Fetch API Headers. */
export type HeaderSource = { get(name: string): string | null };

export type VerifiedAutomationRequest = {
  eventId: string;
  // Unix seconds, from the header.
  timestamp: number;
  // The body exactly as received (it is canonical).
  canonicalBody: string;
  // SHA-256 (hex) of canonicalBody: the identity of the command for idempotency.
  canonicalPayloadHash: string;
  body: Record<string, unknown>;
};

function isJsonContentType(value: string | null): boolean {
  if (value === null) return false;
  const [type, ...parameters] = value.split(";");
  if (type.trim().toLowerCase() !== "application/json") return false;
  if (parameters.length === 0) return true;
  return parameters.length === 1 && /^\s*charset=utf-8\s*$/i.test(parameters[0]);
}

function decodeBody(rawBody: string | Uint8Array): string | null {
  if (typeof rawBody === "string") return rawBody;
  try {
    // ignoreBOM keeps a byte order mark in the text, so JSON parsing refuses it.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(rawBody);
  } catch {
    return null;
  }
}

/*
 * Verifies one inbound request. `method` and `path` are the route's own
 * constants, not values taken from the request. `nowMs` is the server clock.
 */
export async function verifyAutomationRequest(input: {
  secret: string | null | undefined;
  method: string;
  path: string;
  headers: HeaderSource;
  rawBody: string | Uint8Array;
  nowMs: number;
}): Promise<Result<VerifiedAutomationRequest>> {
  const { secret, method, path, headers, rawBody, nowMs } = input;
  if (!isUsableSecret(secret)) return fail("AUTOMATION_NOT_CONFIGURED");
  if (!Number.isFinite(nowMs)) return fail("INTERNAL_ERROR");

  if (!isJsonContentType(headers.get(AUTOMATION_HEADER_NAMES.contentType))) {
    return fail("UNSUPPORTED_MEDIA_TYPE");
  }
  const size = typeof rawBody === "string" ? utf8(rawBody).length : rawBody.byteLength;
  if (size > MAX_BODY_BYTES) return fail("PAYLOAD_TOO_LARGE");

  const timestampHeader = headers.get(AUTOMATION_HEADER_NAMES.timestamp);
  const eventId = headers.get(AUTOMATION_HEADER_NAMES.eventId);
  const signatureHeader = headers.get(AUTOMATION_HEADER_NAMES.signature);
  if (timestampHeader === null || eventId === null || signatureHeader === null) return fail("INVALID_HEADERS");
  if (!TIMESTAMP_PATTERN.test(timestampHeader) || !isSafeEventId(eventId)) return fail("INVALID_HEADERS");
  const version = SIGNATURE_VERSION_PATTERN.exec(signatureHeader);
  if (version !== null && version[1] !== "1") return fail("UNSUPPORTED_VERSION");
  if (!SIGNATURE_PATTERN.test(signatureHeader)) return fail("INVALID_HEADERS");

  const text = decodeBody(rawBody);
  if (text === null) return fail("INVALID_PAYLOAD");

  const timestamp = Number(timestampHeader);
  if (Math.abs(Math.floor(nowMs / 1000) - timestamp) > TIMESTAMP_SKEW_SECONDS) return fail("STALE_TIMESTAMP");

  const expected = await hmacSha256Hex(
    secret,
    buildSigningMessage({ timestamp: timestampHeader, eventId, method, path, canonicalBody: text }),
  );
  if (!constantTimeEqual(`${SIGNATURE_PREFIX}${expected}`, signatureHeader)) return fail("INVALID_SIGNATURE");

  const parsed = parseCanonicalJson(text);
  if (!parsed.ok) return parsed;
  const body = parsed.value;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("INVALID_PAYLOAD");
  const bodyEventId = (body as Record<string, unknown>).eventId;
  if (typeof bodyEventId !== "string") return fail("INVALID_PAYLOAD");
  if (bodyEventId !== eventId) return fail("EVENT_ID_MISMATCH");

  return ok({
    eventId,
    timestamp,
    canonicalBody: text,
    canonicalPayloadHash: await sha256Hex(text),
    body: body as Record<string, unknown>,
  });
}
