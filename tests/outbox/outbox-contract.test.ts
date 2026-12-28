import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { OUTBOX_EVENT_TYPES, RECIPIENT_ROLES } from "../../convex/domain/events";
import schema from "../../convex/schema";
import {
  outboxEventTypeValidator,
  outboxPayloadValidator,
  recipientRoleValidator,
} from "../../convex/lib/validators";

/*
 * Contract checks that need no database (REQ-030-AC1, foundation only): the
 * runtime validators mirror the domain lists, the stored payload is a strict
 * object, and the helper performs no network call or scheduling.
 */

function memberValues(validator: { members: ReadonlyArray<{ value: unknown }> }): unknown[] {
  return validator.members.map((member) => member.value);
}

describe("outbox validators mirror the domain contract", () => {
  it("event types", () => {
    expect(memberValues(outboxEventTypeValidator)).toEqual([...OUTBOX_EVENT_TYPES]);
  });

  it("recipient roles", () => {
    expect(memberValues(recipientRoleValidator)).toEqual([...RECIPIENT_ROLES]);
  });

  it("payload is a strict object with exactly the allowlisted keys", () => {
    expect(outboxPayloadValidator.kind).toBe("object");
    expect(Object.keys(outboxPayloadValidator.fields).sort()).toEqual([
      "eventId",
      "eventType",
      "idempotencyKey",
      "occurredAt",
      "recipient",
      "request",
      "schemaVersion",
    ]);
    expect(Object.keys(outboxPayloadValidator.fields.request.fields).sort()).toEqual([
      "category",
      "endDate",
      "id",
      "startDate",
      "status",
      "toolName",
    ]);
    expect(Object.keys(outboxPayloadValidator.fields.recipient.fields).sort()).toEqual(["role", "userId"]);
  });

  it("payload schema version is the literal 1", () => {
    const version = outboxPayloadValidator.fields.schemaVersion;
    expect(version.kind).toBe("literal");
    expect(version.kind === "literal" && version.value).toBe(1);
  });

  it("payload has no field for contact data, owner or borrower ids", () => {
    const names = [
      ...Object.keys(outboxPayloadValidator.fields),
      ...Object.keys(outboxPayloadValidator.fields.request.fields),
      ...Object.keys(outboxPayloadValidator.fields.recipient.fields),
    ];
    for (const name of names) expect(name).not.toMatch(/email|phone|address|contact|owner|borrower(Id)?$/i);
  });
});

describe("notificationOutbox table", () => {
  it("keeps every earlier field and adds only an optional payload", () => {
    const fields = schema.tables.notificationOutbox.validator.fields;
    expect(Object.keys(fields).sort()).toEqual([
      "attemptCount",
      "createdAt",
      "dedupeKey",
      "entityId",
      "eventId",
      "eventType",
      "lastErrorCode",
      "leaseExpiresAt",
      "leaseOwner",
      "leaseToken",
      "nextAttemptAt",
      "payload",
      "providerRef",
      "status",
      "updatedAt",
    ]);
    // Optional, so rows written before the payload existed stay valid.
    expect(fields.payload.isOptional).toBe("optional");
  });
});

describe("enqueue helper source", () => {
  const source = readFileSync(
    resolve(fileURLToPath(new URL("../../convex/lib/outbox.ts", import.meta.url))),
    "utf8",
  );
  // Compare code only, so the explanatory header may mention what is not done.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  it("makes no network call and schedules nothing", () => {
    expect(code).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|node:http|node:https|ctx\.scheduler|runAfter|runAt/);
    expect(code).not.toMatch(/ctx\.run(Mutation|Query|Action)|internal\.|api\./);
    expect(code).not.toMatch(/"use node"|process\.env/);
  });

  it("does not read the clock or randomness; the caller supplies the time", () => {
    expect(code).not.toMatch(/Date\.now\(|new Date\(|Math\.random|crypto\./);
  });

  it("only inserts into the outbox and reads it by dedupe key", () => {
    expect(code).toMatch(/by_dedupeKey/);
    expect([...code.matchAll(/db\.insert\(\s*"([A-Za-z]+)"/g)].map((match) => match[1])).toEqual([
      "notificationOutbox",
    ]);
    expect(code).not.toMatch(/db\.(patch|replace|delete)\(/);
  });
});
