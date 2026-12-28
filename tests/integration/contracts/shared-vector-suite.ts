import { describe, expect, it } from "vitest";

import { canonicalizeJson, parseCanonicalJson } from "../../../convex/domain/canonicalJson";
import {
  buildSigningMessage,
  hmacSha256Hex,
  sha256Hex,
  signAutomationRequest,
  verifyAutomationRequest,
} from "../../../convex/lib/signatures";
import vectors from "./golden-vectors.json";

/*
 * The golden-vector checks, written once and run in every runtime that carries
 * the contract: Node (tests/integration/contracts) and the Convex-like edge
 * runtime (tests/automation). The vectors in golden-vectors.json are the same
 * ones the n8n workflow tests must pass.
 *
 * No signing key is stored: every run draws a fresh random one, so there is no
 * credential to leak. Only published test vectors (FIPS 180-2, RFC 4231) are used
 * for the HMAC and SHA-256 primitives.
 */

const REFUSED = { ok: false, code: "INVALID_PAYLOAD" };

function freshSecret(): string {
  return `${crypto.randomUUID()}${crypto.randomUUID()}`;
}

export function defineVectorSuite(runtime: string): void {
  describe(`${runtime}: canonical JSON golden vectors`, () => {
    it.each(vectors.canonicalJson.valid)("canonical form: $name", ({ inputJson, canonical }) => {
      expect(canonicalizeJson(JSON.parse(inputJson))).toEqual({ ok: true, value: canonical });
      expect(canonical.startsWith("﻿")).toBe(false);
      // Canonical text is its own canonical form.
      expect(parseCanonicalJson(canonical)).toMatchObject({ ok: true });
    });

    it.each(vectors.canonicalJson.invalid)("no canonical form: $name", ({ inputJson }) => {
      expect(canonicalizeJson(JSON.parse(inputJson))).toEqual(REFUSED);
    });

    it.each(vectors.canonicalJson.nonCanonicalRaw)("refused as received text: $name", ({ raw }) => {
      expect(parseCanonicalJson(raw)).toEqual(REFUSED);
    });
  });

  describe(`${runtime}: hash and HMAC primitives`, () => {
    it.each(vectors.primitives.sha256)("SHA-256 of $input", async ({ input, hex }) => {
      expect(await sha256Hex(input)).toBe(hex);
    });

    it.each(vectors.primitives.hmacSha256)("HMAC-SHA-256, $name", async ({ key, message, hex }) => {
      expect(await hmacSha256Hex(key, message)).toBe(hex);
    });
  });

  describe(`${runtime}: signed message golden vectors`, () => {
    it.each(vectors.messages)("message text: $name", ({ timestamp, eventId, method, path, body, canonicalBody, message }) => {
      expect(canonicalizeJson(body)).toEqual({ ok: true, value: canonicalBody });
      expect(buildSigningMessage({ timestamp, eventId, method, path, canonicalBody })).toBe(message);
      // The method is signed in upper case whatever case the caller gives.
      expect(buildSigningMessage({ timestamp, eventId, method: method.toLowerCase(), path, canonicalBody })).toBe(message);
    });

    it.each(vectors.messages)(
      "sign then verify, $name: the signature is HMAC-SHA-256 of the message",
      async ({ timestamp, eventId, method, path, body, canonicalBody, message }) => {
        const secret = freshSecret();
        const signed = await signAutomationRequest({
          secret,
          timestampSeconds: Number(timestamp),
          eventId,
          method,
          path,
          body,
        });
        if (!signed.ok) throw new Error(`signing refused: ${signed.code}`);
        expect(signed.value.body).toBe(canonicalBody);
        expect(signed.value.headers).toEqual({
          "Content-Type": "application/json",
          "X-LendLoop-Timestamp": timestamp,
          "X-LendLoop-Event-Id": eventId,
          "X-LendLoop-Signature": `v1=${await hmacSha256Hex(secret, message)}`,
        });

        const verified = await verifyAutomationRequest({
          secret,
          method,
          path,
          headers: new Headers(signed.value.headers),
          rawBody: signed.value.body,
          nowMs: Number(timestamp) * 1000,
        });
        expect(verified.ok).toBe(true);
        if (verified.ok) {
          expect(verified.value.eventId).toBe(eventId);
          expect(verified.value.canonicalBody).toBe(canonicalBody);
          expect(verified.value.canonicalPayloadHash).toBe(await sha256Hex(canonicalBody));
        }
      },
    );

    it.each(vectors.messages)("any change to what is signed breaks the signature, $name", async (vector) => {
      const { timestamp, eventId, method, path, body } = vector;
      const secret = freshSecret();
      const signed = await signAutomationRequest({ secret, timestampSeconds: Number(timestamp), eventId, method, path, body });
      if (!signed.ok) throw new Error(`signing refused: ${signed.code}`);
      const nowMs = Number(timestamp) * 1000;
      const verify = (over: { path?: string; method?: string; rawBody?: string; headers?: Record<string, string>; secret?: string }) =>
        verifyAutomationRequest({
          secret: over.secret ?? secret,
          method: over.method ?? method,
          path: over.path ?? path,
          headers: new Headers({ ...signed.value.headers, ...over.headers }),
          rawBody: over.rawBody ?? signed.value.body,
          nowMs,
        });

      expect((await verify({})).ok).toBe(true);
      const bad = { ok: false, code: "INVALID_SIGNATURE" };
      expect(await verify({ path: `${path}x` })).toEqual(bad);
      expect(await verify({ method: "PUT" })).toEqual(bad);
      expect(await verify({ secret: freshSecret() })).toEqual(bad);
      expect(await verify({ headers: { "X-LendLoop-Timestamp": String(Number(timestamp) + 1) } })).toEqual(bad);
      // A different but well-formed body with the original signature.
      expect(await verify({ rawBody: signed.value.body.replace("1", "2") })).toEqual(bad);
    });
  });
}
