/*
 * Automation contract, version 1: constants, strict payload parsers and the
 * pure rules for receipts and callback state. No framework imports, no clock,
 * no environment and no randomness (the caller supplies every time).
 *
 * Every inbound body is an allowlist: a key that is not listed is refused, never
 * dropped. Nothing here accepts an owner, role, trusted flag, availability or
 * overdue status from n8n. Failures return a stable code only and never echo the
 * rejected value.
 *
 * Parsers return clean copies with no undefined members, so they can be passed
 * straight to a Convex function.
 */
import type { OutboxStatus } from "./catalog";
import { isBefore, isOverdueOn, isValidDateString, todayUtc } from "./dates";
import { fail, ok, type ErrorCode, type Failure, type Result } from "./errors";
import { isSafeId } from "./events";

export const AUTOMATION_CONTRACT_VERSION = 1 as const;

// Exact paths. The signature covers the path, so a request cannot be replayed
// against another endpoint.
export const AUTOMATION_PATHS = {
  overdueQuery: "/api/automation/v1/overdue/query",
  remindersWriteback: "/api/automation/v1/reminders/writeback",
  eventsWriteback: "/api/automation/v1/events/writeback",
  failures: "/api/automation/v1/failures",
  // Outbound: Convex to n8n.
  n8nEvents: "/webhook/lendloop/v1/events",
} as const;

export const AUTOMATION_HEADER_NAMES = {
  contentType: "Content-Type",
  timestamp: "X-LendLoop-Timestamp",
  eventId: "X-LendLoop-Event-Id",
  signature: "X-LendLoop-Signature",
} as const;

export const SIGNATURE_PREFIX = "v1=" as const;
export const TIMESTAMP_SKEW_SECONDS = 300;
// Bodies are small; anything larger is refused before it is parsed.
export const MAX_BODY_BYTES = 16384;
export const EVENT_ID_MAX = 128;
export const IDEMPOTENCY_KEY_MAX = 200;
export const PROVIDER_REF_MAX = 128;
export const ERROR_CODE_MAX = 64;
export const OVERDUE_QUERY_LIMIT_MAX = 100;

export const WRITE_OPERATIONS = ["reminders.writeback", "events.writeback", "failures"] as const;
export type WriteOperation = (typeof WRITE_OPERATIONS)[number];

export const REMINDER_OUTCOMES = ["sent", "failed", "skipped"] as const;
export type ReminderOutcome = (typeof REMINDER_OUTCOMES)[number];

export const EVENT_WRITEBACK_OUTCOMES = ["sent", "failed", "exhausted"] as const;
export type EventWritebackOutcome = (typeof EVENT_WRITEBACK_OUTCOMES)[number];

export const FAILURE_CLASSES = ["transient", "permanent", "unknown"] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

// What a successful write answers. "recorded": a row was written. "accepted": the
// event write-back was validated, applied to the outbox row (or already agreed
// with a terminal row) and receipted.
export const RECEIPT_OUTCOMES = ["recorded", "accepted"] as const;
export type ReceiptOutcome = (typeof RECEIPT_OUTCOMES)[number];

// The HTTP status of every code an automation response may carry. Anything else
// is answered as INTERNAL_ERROR.
export const AUTOMATION_HTTP_STATUS: Readonly<Partial<Record<ErrorCode, number>>> = {
  INVALID_HEADERS: 400,
  UNSUPPORTED_VERSION: 400,
  INVALID_PAYLOAD: 400,
  EVENT_ID_MISMATCH: 400,
  INVALID_SIGNATURE: 401,
  STALE_TIMESTAMP: 401,
  REQUEST_NOT_FOUND: 404,
  EVENT_NOT_FOUND: 404,
  IDEMPOTENCY_KEY_REUSED: 409,
  CALLBACK_STATE_CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  INTERNAL_ERROR: 500,
  AUTOMATION_NOT_CONFIGURED: 503,
};

/** The HTTP status for a code, or 500 for a code that is not in the contract. */
export function automationStatusFor(code: ErrorCode): number {
  return AUTOMATION_HTTP_STATUS[code] ?? 500;
}

/** The code that is actually sent: an unknown code is answered as INTERNAL_ERROR. */
export function automationCodeFor(code: ErrorCode): ErrorCode {
  return AUTOMATION_HTTP_STATUS[code] === undefined ? "INTERNAL_ERROR" : code;
}

const IDEMPOTENCY_KEY = /^[\x21-\x7E]+$/;
const PROVIDER_REF = /^[\x21-\x7E]{1,128}$/;
const TOKEN = /^[A-Za-z0-9_-]{1,128}$/;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** The stable event or command id: 1 to 128 printable ASCII, no spaces, ":" or ".". */
export function isSafeEventId(value: unknown): value is string {
  return isSafeId(value);
}

/** The idempotency key: 1 to 200 printable ASCII characters, no spaces. */
export function isSafeIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && value.length <= IDEMPOTENCY_KEY_MAX && IDEMPOTENCY_KEY.test(value);
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

type Raw = Record<string, unknown>;

const invalid = (): Failure => fail("INVALID_PAYLOAD");

// An object with every required key, no key outside the allowlist.
function shape(value: unknown, required: readonly string[], optional: readonly string[] = []): Raw | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Raw;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(record, key);
  if (!required.every(has)) return null;
  if (!Object.keys(record).every((key) => required.includes(key) || optional.includes(key))) return null;
  return record;
}

// A schemaVersion that is a safe integer other than 1 is an unsupported version;
// anything else that is not 1 is a malformed payload.
function checkVersion(record: Raw): Failure | null {
  const version = record.schemaVersion;
  if (version === AUTOMATION_CONTRACT_VERSION) return null;
  return typeof version === "number" && Number.isSafeInteger(version) ? fail("UNSUPPORTED_VERSION") : invalid();
}

function optionalText(record: Raw, key: string, pattern: RegExp): string | undefined | Failure {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return undefined;
  const value = record[key];
  return typeof value === "string" && pattern.test(value) ? value : invalid();
}

function isFailure(value: unknown): value is Failure {
  return typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === false;
}

function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

/* ---------- POST /api/automation/v1/overdue/query ---------- */

export type OverdueQuery = { schemaVersion: 1; eventId: string; limit: number; cursor?: string };

export function parseOverdueQuery(value: unknown): Result<OverdueQuery> {
  const record = shape(value, ["schemaVersion", "eventId", "limit"], ["cursor"]);
  if (record === null) return invalid();
  const version = checkVersion(record);
  if (version !== null) return version;
  const { eventId, limit } = record;
  if (!isSafeEventId(eventId)) return invalid();
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > OVERDUE_QUERY_LIMIT_MAX) {
    return invalid();
  }
  const cursor = optionalText(record, "cursor", TOKEN);
  if (isFailure(cursor)) return cursor;
  return ok({
    schemaVersion: AUTOMATION_CONTRACT_VERSION,
    eventId,
    limit,
    ...(cursor === undefined ? {} : { cursor }),
  });
}

/* ---------- POST /api/automation/v1/reminders/writeback ---------- */

export type ReminderWriteback = {
  schemaVersion: 1;
  eventId: string;
  idempotencyKey: string;
  requestId: string;
  reminderDateUtc: string;
  outcome: ReminderOutcome;
  providerRef?: string;
  errorCode?: string;
};

export function parseReminderWriteback(value: unknown): Result<ReminderWriteback> {
  const record = shape(
    value,
    ["schemaVersion", "eventId", "idempotencyKey", "requestId", "reminderDateUtc", "outcome"],
    ["providerRef", "errorCode"],
  );
  if (record === null) return invalid();
  const version = checkVersion(record);
  if (version !== null) return version;
  const { eventId, idempotencyKey, requestId, reminderDateUtc, outcome } = record;
  if (!isSafeEventId(eventId) || !isSafeIdempotencyKey(idempotencyKey)) return invalid();
  if (!isSafeId(requestId) || !isValidDateString(reminderDateUtc)) return invalid();
  if (!isOneOf(REMINDER_OUTCOMES, outcome)) return invalid();
  const providerRef = optionalText(record, "providerRef", PROVIDER_REF);
  if (isFailure(providerRef)) return providerRef;
  const errorCode = optionalText(record, "errorCode", ERROR_CODE);
  if (isFailure(errorCode)) return errorCode;
  // sent: no error code. failed: an error code is required. skipped: no provider ref.
  if (outcome === "sent" && errorCode !== undefined) return invalid();
  if (outcome === "failed" && errorCode === undefined) return invalid();
  if (outcome === "skipped" && providerRef !== undefined) return invalid();
  return ok({
    schemaVersion: AUTOMATION_CONTRACT_VERSION,
    eventId,
    idempotencyKey,
    requestId,
    reminderDateUtc,
    outcome,
    ...(providerRef === undefined ? {} : { providerRef }),
    ...(errorCode === undefined ? {} : { errorCode }),
  });
}

/* ---------- POST /api/automation/v1/events/writeback ---------- */

// eventId is the outbox event the command is about; idempotencyKey identifies the
// command itself, so a retry reuses it and a different command does not.
export type EventWriteback = {
  schemaVersion: 1;
  eventId: string;
  idempotencyKey: string;
  outcome: EventWritebackOutcome;
  providerRef?: string;
  errorCode?: string;
};

export function parseEventWriteback(value: unknown): Result<EventWriteback> {
  const record = shape(
    value,
    ["schemaVersion", "eventId", "idempotencyKey", "outcome"],
    ["providerRef", "errorCode"],
  );
  if (record === null) return invalid();
  const version = checkVersion(record);
  if (version !== null) return version;
  const { eventId, idempotencyKey, outcome } = record;
  if (!isSafeEventId(eventId) || !isSafeIdempotencyKey(idempotencyKey)) return invalid();
  if (!isOneOf(EVENT_WRITEBACK_OUTCOMES, outcome)) return invalid();
  const providerRef = optionalText(record, "providerRef", PROVIDER_REF);
  if (isFailure(providerRef)) return providerRef;
  const errorCode = optionalText(record, "errorCode", ERROR_CODE);
  if (isFailure(errorCode)) return errorCode;
  // sent: no error code. failed and exhausted: an error code and no provider ref.
  if (outcome === "sent" && errorCode !== undefined) return invalid();
  if (outcome !== "sent" && (errorCode === undefined || providerRef !== undefined)) return invalid();
  return ok({
    schemaVersion: AUTOMATION_CONTRACT_VERSION,
    eventId,
    idempotencyKey,
    outcome,
    ...(providerRef === undefined ? {} : { providerRef }),
    ...(errorCode === undefined ? {} : { errorCode }),
  });
}

/* ---------- POST /api/automation/v1/failures ---------- */

export type FailureReport = {
  schemaVersion: 1;
  eventId: string;
  idempotencyKey: string;
  failureClass: FailureClass;
  errorCode: string;
  workflowId?: string;
  executionId?: string;
  correlationId?: string;
};

export function parseFailureReport(value: unknown): Result<FailureReport> {
  const record = shape(
    value,
    ["schemaVersion", "eventId", "idempotencyKey", "failureClass", "errorCode"],
    ["workflowId", "executionId", "correlationId"],
  );
  if (record === null) return invalid();
  const version = checkVersion(record);
  if (version !== null) return version;
  const { eventId, idempotencyKey, failureClass, errorCode } = record;
  if (!isSafeEventId(eventId) || !isSafeIdempotencyKey(idempotencyKey)) return invalid();
  if (!isOneOf(FAILURE_CLASSES, failureClass)) return invalid();
  if (typeof errorCode !== "string" || !ERROR_CODE.test(errorCode)) return invalid();
  const workflowId = optionalText(record, "workflowId", TOKEN);
  if (isFailure(workflowId)) return workflowId;
  const executionId = optionalText(record, "executionId", TOKEN);
  if (isFailure(executionId)) return executionId;
  const correlationId = optionalText(record, "correlationId", TOKEN);
  if (isFailure(correlationId)) return correlationId;
  return ok({
    schemaVersion: AUTOMATION_CONTRACT_VERSION,
    eventId,
    idempotencyKey,
    failureClass,
    errorCode,
    ...(workflowId === undefined ? {} : { workflowId }),
    ...(executionId === undefined ? {} : { executionId }),
    ...(correlationId === undefined ? {} : { correlationId }),
  });
}

/* ---------- receipts and callback state ---------- */

export type ReceiptDecision = "first" | "replay" | "reused";

/*
 * What to do with a command, given the receipt already stored for its
 * (operation, idempotency key) and the SHA-256 of its canonical body:
 * first  - no receipt yet: apply it once and store the receipt.
 * replay - same key, same body: answer the stored outcome, change nothing.
 * reused - same key, different body: refuse with IDEMPOTENCY_KEY_REUSED.
 */
export function decideReceipt(
  existing: { canonicalPayloadHash: string } | null,
  canonicalPayloadHash: string,
): ReceiptDecision {
  if (existing === null) return "first";
  return existing.canonicalPayloadHash === canonicalPayloadHash ? "replay" : "reused";
}

const TERMINAL_OUTBOX_STATUSES: readonly OutboxStatus[] = ["sent", "exhausted"];

/*
 * A delivery write-back cannot move an event out of a terminal state: sent and
 * exhausted stay as they are. A different command that says the same thing is
 * accepted; one that says anything else is CALLBACK_STATE_CONFLICT.
 */
export function checkEventWritebackState(rowStatus: OutboxStatus, outcome: EventWritebackOutcome): Result<true> {
  if (TERMINAL_OUTBOX_STATUSES.includes(rowStatus) && rowStatus !== outcome) {
    return fail("CALLBACK_STATE_CONFLICT");
  }
  return ok(true);
}

/** One reminder per loan per UTC day, keyed by the request and the date. */
export function reminderKeyFor(requestId: string, reminderDateUtc: string): string {
  return `${requestId}:${reminderDateUtc}`;
}

/*
 * Whether a reminder outcome may be recorded. `today` is the server's UTC date.
 * Overdue status is derived here from the stored end date, never from n8n: the
 * loan must have been approved (and may since have been returned) and its end
 * date must be before the reminder date. A reminder dated in the future is
 * malformed.
 *
 * A returned loan is owed a reminder only if it was still out on the reminder
 * day, so the stored `returnedAt` decides: it must be present (a finite integer)
 * and its UTC date must be on or after the reminder date. A loan returned on the
 * reminder day is accepted; one returned earlier, or a returned row with no
 * `returnedAt`, is CALLBACK_STATE_CONFLICT. An approved loan does not read it.
 */
export function checkReminderWriteback(input: {
  requestStatus: string;
  endDate: string;
  reminderDateUtc: string;
  today: string;
  returnedAt?: number | undefined;
}): Result<true> {
  if (isBefore(input.today, input.reminderDateUtc)) return invalid();
  if (input.requestStatus !== "approved" && input.requestStatus !== "returned") {
    return fail("CALLBACK_STATE_CONFLICT");
  }
  if (!isOverdueOn(input.endDate, input.reminderDateUtc)) return fail("CALLBACK_STATE_CONFLICT");
  if (input.requestStatus === "returned" && !wasOutOn(input.returnedAt, input.reminderDateUtc)) {
    return fail("CALLBACK_STATE_CONFLICT");
  }
  return ok(true);
}

// True when returnedAt is a finite integer instant whose UTC date is on or after
// the reminder date. Anything else, including an instant outside the range of
// dates, is not.
function wasOutOn(returnedAt: unknown, reminderDateUtc: string): boolean {
  if (typeof returnedAt !== "number" || !Number.isSafeInteger(returnedAt)) return false;
  try {
    return !isBefore(todayUtc(returnedAt), reminderDateUtc);
  } catch {
    return false;
  }
}
