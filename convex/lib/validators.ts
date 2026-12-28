import { ConvexError, v } from "convex/values";

import { errorData, type ErrorCode, type Result } from "../domain/errors";

/*
 * Reusable Convex runtime validators and safe error helpers.
 *
 * Convex validators check shape and enum membership. Lengths, dates, text rules
 * and state transitions are checked by convex/domain and must be run inside the
 * function (see validateToolInput, validateRequestDates, authorizeTransition).
 *
 * The enum literals below mirror convex/domain/catalog.ts; a test keeps them
 * identical. Argument shapes deliberately contain no owner, borrower, role,
 * trusted flag, status, availability or overdue field: the server derives those.
 */

export const categoryValidator = v.union(
  v.literal("tools"),
  v.literal("electronics"),
  v.literal("kitchen"),
  v.literal("garden"),
  v.literal("sports"),
  v.literal("outdoor"),
  v.literal("home"),
  v.literal("other"),
);

export const conditionValidator = v.union(
  v.literal("new"),
  v.literal("good"),
  v.literal("fair"),
  v.literal("needs_repair"),
);

export const toolStatusValidator = v.union(v.literal("active"), v.literal("removed"));

export const borrowStatusValidator = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("returned"),
);

export const outboxStatusValidator = v.union(
  v.literal("pending"),
  v.literal("delivering"),
  v.literal("sent"),
  v.literal("exhausted"),
);

/*
 * Notification event contract v1. The literals mirror convex/domain/events.ts
 * and a test keeps them identical.
 *
 * v.object rejects any key that is not listed, so a stored payload cannot carry
 * contact data or extra ids. Convex has no integer validator for plain numbers:
 * occurredAt is a v.number() here and the enqueue helper (validateEventPayload)
 * refuses anything that is not an integer before it is stored.
 */
export const outboxEventTypeValidator = v.union(
  v.literal("borrow_request.created"),
  v.literal("borrow_request.approved"),
  v.literal("borrow_request.declined"),
  v.literal("borrow_request.returned"),
);

export const recipientRoleValidator = v.union(v.literal("lender"), v.literal("borrower"));

export const outboxPayloadValidator = v.object({
  schemaVersion: v.literal(1),
  eventId: v.string(),
  eventType: outboxEventTypeValidator,
  occurredAt: v.number(),
  request: v.object({
    id: v.string(),
    toolName: v.string(),
    category: categoryValidator,
    startDate: v.string(),
    endDate: v.string(),
    status: borrowStatusValidator,
  }),
  recipient: v.object({
    userId: v.string(),
    role: recipientRoleValidator,
  }),
  idempotencyKey: v.string(),
});

/*
 * Automation contract v1 (docs/automation-contract.md). The literals mirror
 * convex/domain/automationContract.ts and a test keeps them identical.
 *
 * Every shape is a strict v.object (an unknown key is refused) and none uses
 * v.any(). Lengths and character sets are checked by the domain parsers, which
 * the internal functions run again before anything is written.
 */
export const automationOperationValidator = v.union(
  v.literal("reminders.writeback"),
  v.literal("events.writeback"),
  v.literal("failures"),
);

export const reminderOutcomeValidator = v.union(v.literal("sent"), v.literal("failed"), v.literal("skipped"));

// What a stored reminder row may say. "reserved" is written only by the server, when
// the overdue selection hands a loan out; n8n can report sent, failed or skipped only
// (reminderOutcomeValidator), and a reserved row is never a delivered reminder.
export const storedReminderOutcomeValidator = v.union(
  v.literal("sent"),
  v.literal("failed"),
  v.literal("skipped"),
  v.literal("reserved"),
);

export const eventWritebackOutcomeValidator = v.union(
  v.literal("sent"),
  v.literal("failed"),
  v.literal("exhausted"),
);

export const failureClassValidator = v.union(
  v.literal("transient"),
  v.literal("permanent"),
  v.literal("unknown"),
);

export const receiptOutcomeValidator = v.union(v.literal("recorded"), v.literal("accepted"));

export const reminderWritebackPayloadValidator = v.object({
  schemaVersion: v.literal(1),
  eventId: v.string(),
  idempotencyKey: v.string(),
  requestId: v.string(),
  reminderDateUtc: v.string(),
  outcome: reminderOutcomeValidator,
  providerRef: v.optional(v.string()),
  errorCode: v.optional(v.string()),
});

export const eventWritebackPayloadValidator = v.object({
  schemaVersion: v.literal(1),
  eventId: v.string(),
  idempotencyKey: v.string(),
  outcome: eventWritebackOutcomeValidator,
  providerRef: v.optional(v.string()),
  errorCode: v.optional(v.string()),
});

export const failureReportPayloadValidator = v.object({
  schemaVersion: v.literal(1),
  eventId: v.string(),
  idempotencyKey: v.string(),
  failureClass: failureClassValidator,
  errorCode: v.string(),
  workflowId: v.optional(v.string()),
  executionId: v.optional(v.string()),
  correlationId: v.optional(v.string()),
});

// One verified write-back command. The HTTP layer builds it after the signature,
// the canonical form and the schema have been checked; it is never a public
// argument.
export const automationCommandValidator = v.union(
  v.object({ operation: v.literal("reminders.writeback"), payload: reminderWritebackPayloadValidator }),
  v.object({ operation: v.literal("events.writeback"), payload: eventWritebackPayloadValidator }),
  v.object({ operation: v.literal("failures"), payload: failureReportPayloadValidator }),
);

export const applyAutomationCommandArgs = {
  // SHA-256 (lower case hex) of the canonical request body.
  canonicalPayloadHash: v.string(),
  command: automationCommandValidator,
};

// One loan on an overdue page, as it is stored in a query receipt: the five fields
// of OverdueItem (convex/domain/overdue.ts) and nothing else.
export const overdueItemValidator = v.object({
  reminderKey: v.string(),
  requestId: v.string(),
  toolName: v.string(),
  endDate: v.string(),
  recipientUserId: v.string(),
});

// The arguments of the internal overdue selection. limit and cursor come from the
// signed request; nowMs is the server clock, read by the HTTP action after the
// signature check. eventId is the verified event id of the request (it equals the
// header) and canonicalPayloadHash is the SHA-256 of its canonical body, both from
// the signature check, so a repeat of the query can be recognised. n8n never
// supplies a date, a time or a status.
export const reserveOverdueArgs = {
  limit: v.number(),
  cursor: v.optional(v.string()),
  nowMs: v.number(),
  eventId: v.string(),
  canonicalPayloadHash: v.string(),
};

/*
 * What a delivery attempt came to, as the dispatcher reports it to the internal
 * completion function. A code is checked again by safeFailureCode before it is
 * stored, so only a stable upper case code can reach a row. No body, header or
 * exception text is part of a result.
 */
export const deliveryResultValidator = v.union(
  v.object({ kind: v.literal("sent") }),
  v.object({ kind: v.literal("retry"), code: v.string(), retryAfterMs: v.optional(v.number()) }),
  v.object({ kind: v.literal("permanent"), code: v.string() }),
  v.object({ kind: v.literal("unconfigured") }),
);

// A worker names the row and the lease token it was given. The row accepts the
// result only while that token is still the row's lease.
export const completeDeliveryArgs = {
  outboxId: v.id("notificationOutbox"),
  leaseToken: v.string(),
  result: deliveryResultValidator,
};

// Tool content supplied by the owner. Length and text rules: validateToolInput.
const toolContentArgs = {
  name: v.string(),
  category: categoryValidator,
  condition: conditionValidator,
  description: v.optional(v.string()),
};

export const createToolArgs = { ...toolContentArgs };

export const updateToolArgs = { toolId: v.id("tools"), ...toolContentArgs };

export const removeToolArgs = { toolId: v.id("tools") };

// Admin functions name the target only. Whether the caller is an admin is
// decided on the server from the allowlist; the trusted-lender flag is set by
// which function is called (mark or unmark), never by an argument.
export const adminUserArgs = { userId: v.id("users") };

// The most rows any admin list returns. A list asks for one more row than this
// so it can say whether it was cut short.
export const ADMIN_LIST_LIMIT = 200;

// Dates are YYYY-MM-DD strings; validateRequestDates checks them.
export const createBorrowRequestArgs = {
  toolId: v.id("tools"),
  startDate: v.string(),
  endDate: v.string(),
};

// Approve, decline and return are separate functions that each fix the target
// status, so the client can only name the request.
export const requestTransitionArgs = { requestId: v.id("borrowRequests") };

/** Throw a ConvexError whose data is only the stable code. */
export function throwDomainError(code: ErrorCode): never {
  throw new ConvexError(errorData(code));
}

/** Return the value of a successful rule check, or throw its stable code. */
export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) return throwDomainError(result.code);
  return result.value;
}
