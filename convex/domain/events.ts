/*
 * Notification event contract, version 1. Pure functions: no framework imports,
 * no clock and no randomness, so every key and payload is reproducible.
 *
 * A transition of a borrow request produces one event for one recipient:
 *
 *   borrow_request.created   -> the tool owner   (role "lender")
 *   borrow_request.approved  -> the borrower     (role "borrower")
 *   borrow_request.declined  -> the borrower     (role "borrower")
 *   borrow_request.returned  -> the tool owner   (role "lender")
 *
 * The recipient is a user reference plus a role. Contact data is never stored
 * here; the delivery side resolves it later through a signed endpoint.
 *
 * Keys are derived from event type and request id, so one transition can be
 * enqueued once at most:
 *
 *   dedupeKey      "<eventType>:<requestId>"   (also the idempotency key)
 *   eventId        "evt_" plus the dedupe key with "." and ":" written as "_"
 *
 * The event id is opaque to consumers: they must compare it, not parse it.
 *
 * The payload is an allowlist. Anything outside the listed keys, at any level,
 * is refused rather than dropped.
 */
import { BORROW_STATUSES, LIMITS, TOOL_CATEGORIES, type BorrowStatus, type ToolCategory } from "./catalog";
import { inclusiveDays, isValidDateString } from "./dates";
import { fail, ok, type Result } from "./errors";
import { codePointLength, hasControlCharacter } from "./text";

export const OUTBOX_EVENT_TYPES = [
  "borrow_request.created",
  "borrow_request.approved",
  "borrow_request.declined",
  "borrow_request.returned",
] as const;
export type OutboxEventType = (typeof OUTBOX_EVENT_TYPES)[number];

export const RECIPIENT_ROLES = ["lender", "borrower"] as const;
export type RecipientRole = (typeof RECIPIENT_ROLES)[number];

export const EVENT_SCHEMA_VERSION = 1 as const;

export type Recipient = { userId: string; role: RecipientRole };

export type EventRequest = {
  id: string;
  toolName: string;
  category: ToolCategory;
  startDate: string;
  endDate: string;
  status: BorrowStatus;
};

export type OutboxEventPayload = {
  schemaVersion: typeof EVENT_SCHEMA_VERSION;
  eventId: string;
  eventType: OutboxEventType;
  // Integer Unix time in milliseconds.
  occurredAt: number;
  request: EventRequest;
  recipient: Recipient;
  idempotencyKey: string;
};

export type RequestParties = { ownerId: string; borrowerId: string };

const RECIPIENT_ROLE_FOR: Readonly<Record<OutboxEventType, RecipientRole>> = {
  "borrow_request.created": "lender",
  "borrow_request.approved": "borrower",
  "borrow_request.declined": "borrower",
  "borrow_request.returned": "lender",
};

// The status a request holds once the transition behind the event is done.
const REQUEST_STATUS_FOR: Readonly<Record<OutboxEventType, BorrowStatus>> = {
  "borrow_request.created": "pending",
  "borrow_request.approved": "approved",
  "borrow_request.declined": "declined",
  "borrow_request.returned": "returned",
};

const PAYLOAD_KEYS = [
  "eventId",
  "eventType",
  "idempotencyKey",
  "occurredAt",
  "recipient",
  "request",
  "schemaVersion",
] as const;
const REQUEST_KEYS = ["category", "endDate", "id", "startDate", "status", "toolName"] as const;
const RECIPIENT_KEYS = ["role", "userId"] as const;

// Printable ASCII without spaces, without the key separator ":" and without "."
// (the event id writes both as "_", so "a.b" and "a_b" would collide).
const SAFE_ID = /^[\x21-\x2D\x2F-\x39\x3B-\x7E]{1,128}$/;

const invalid = () => fail("VALIDATION_ERROR");

/** 1 to 128 printable ASCII characters, no spaces, no ":" and no ".". */
export function isSafeId(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID.test(value);
}

export function isOutboxEventType(value: unknown): value is OutboxEventType {
  return typeof value === "string" && (OUTBOX_EVENT_TYPES as readonly string[]).includes(value);
}

function isRecipientRole(value: unknown): value is RecipientRole {
  return typeof value === "string" && (RECIPIENT_ROLES as readonly string[]).includes(value);
}

function isCategory(value: unknown): value is ToolCategory {
  return typeof value === "string" && (TOOL_CATEGORIES as readonly string[]).includes(value);
}

function isBorrowStatus(value: unknown): value is BorrowStatus {
  return typeof value === "string" && (BORROW_STATUSES as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

/** Who is told about an event type. */
export function recipientRoleFor(eventType: OutboxEventType): RecipientRole {
  return RECIPIENT_ROLE_FOR[eventType];
}

/** The status a request has once the transition behind the event is complete. */
export function requestStatusFor(eventType: OutboxEventType): BorrowStatus {
  return REQUEST_STATUS_FOR[eventType];
}

/*
 * Resolves the recipient from the stored request parties. The ids come from the
 * database row, never from a client or from n8n.
 */
export function recipientFor(eventType: OutboxEventType, parties: RequestParties): Result<Recipient> {
  if (!isOutboxEventType(eventType)) return invalid();
  const role = RECIPIENT_ROLE_FOR[eventType];
  const userId = role === "lender" ? parties.ownerId : parties.borrowerId;
  if (!isSafeId(userId)) return invalid();
  return ok({ userId, role });
}

/** "<eventType>:<requestId>". The same transition always yields the same key. */
export function dedupeKeyFor(eventType: OutboxEventType, requestId: string): Result<string> {
  if (!isOutboxEventType(eventType) || !isSafeId(requestId)) return invalid();
  return ok(`${eventType}:${requestId}`);
}

/** Stable opaque event id derived from the dedupe key. */
export function eventIdFor(eventType: OutboxEventType, requestId: string): Result<string> {
  const key = dedupeKeyFor(eventType, requestId);
  if (!key.ok) return key;
  return ok(`evt_${key.value.replace(/[.:]/g, "_")}`);
}

function validRange(startDate: unknown, endDate: unknown): boolean {
  return isValidDateString(startDate) && isValidDateString(endDate) && inclusiveDays(startDate, endDate) >= 1;
}

/*
 * Checks a payload against the whole contract and returns a clean copy.
 * Extra keys, wrong types, non-integer times and values that disagree with the
 * event type (status, role, event id, idempotency key) are all refused.
 */
export function validateEventPayload(value: unknown): Result<OutboxEventPayload> {
  if (!isRecord(value) || !hasExactKeys(value, PAYLOAD_KEYS)) return invalid();
  if (value.schemaVersion !== EVENT_SCHEMA_VERSION) return invalid();

  const eventType = value.eventType;
  if (!isOutboxEventType(eventType)) return invalid();

  const occurredAt = value.occurredAt;
  if (typeof occurredAt !== "number" || !Number.isSafeInteger(occurredAt) || occurredAt < 0) return invalid();

  const request = value.request;
  if (!isRecord(request) || !hasExactKeys(request, REQUEST_KEYS)) return invalid();
  const { id, toolName, category, startDate, endDate, status } = request;
  if (!isSafeId(id)) return invalid();
  if (typeof toolName !== "string") return invalid();
  const toolNameLength = codePointLength(toolName);
  if (toolNameLength < 1 || toolNameLength > LIMITS.TOOL_NAME_MAX) return invalid();
  // Same text rule as a listing name: no control, line separator, lone surrogate
  // or bidirectional control characters, so a snapshot cannot smuggle them into
  // a notification.
  if (hasControlCharacter(toolName)) return invalid();
  if (!isCategory(category)) return invalid();
  if (!validRange(startDate, endDate)) return invalid();
  if (!isBorrowStatus(status) || status !== REQUEST_STATUS_FOR[eventType]) return invalid();

  const recipient = value.recipient;
  if (!isRecord(recipient) || !hasExactKeys(recipient, RECIPIENT_KEYS)) return invalid();
  const recipientId = recipient.userId;
  const recipientRole = recipient.role;
  if (!isSafeId(recipientId)) return invalid();
  if (!isRecipientRole(recipientRole) || recipientRole !== RECIPIENT_ROLE_FOR[eventType]) return invalid();

  const eventId = eventIdFor(eventType, id);
  const dedupeKey = dedupeKeyFor(eventType, id);
  if (!eventId.ok || !dedupeKey.ok) return invalid();
  if (value.eventId !== eventId.value || value.idempotencyKey !== dedupeKey.value) return invalid();

  return ok({
    schemaVersion: EVENT_SCHEMA_VERSION,
    eventId: eventId.value,
    eventType,
    occurredAt,
    request: {
      id,
      toolName,
      category,
      startDate: startDate as string,
      endDate: endDate as string,
      status,
    },
    recipient: { userId: recipientId, role: recipientRole },
    idempotencyKey: dedupeKey.value,
  });
}

/*
 * Builds the payload for one transition from the stored request. Only the
 * allowlisted fields are copied; the owner and borrower ids are used to pick the
 * recipient and are not part of the output.
 */
export function buildEventPayload(input: {
  eventType: OutboxEventType;
  occurredAt: number;
  request: EventRequest;
  parties: RequestParties;
}): Result<OutboxEventPayload> {
  const { eventType, occurredAt, request, parties } = input;
  if (!isOutboxEventType(eventType) || !isRecord(request) || !isRecord(parties)) return invalid();

  const recipient = recipientFor(eventType, parties);
  if (!recipient.ok) return recipient;
  const eventId = eventIdFor(eventType, request.id);
  const dedupeKey = dedupeKeyFor(eventType, request.id);
  if (!eventId.ok || !dedupeKey.ok) return invalid();

  return validateEventPayload({
    schemaVersion: EVENT_SCHEMA_VERSION,
    eventId: eventId.value,
    eventType,
    occurredAt,
    request: {
      id: request.id,
      toolName: request.toolName,
      category: request.category,
      startDate: request.startDate,
      endDate: request.endDate,
      status: request.status,
    },
    recipient: { userId: recipient.value.userId, role: recipient.value.role },
    idempotencyKey: dedupeKey.value,
  });
}
