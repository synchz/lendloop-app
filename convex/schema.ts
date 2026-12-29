import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

import {
  automationOperationValidator,
  borrowStatusValidator,
  categoryValidator,
  conditionValidator,
  failureClassValidator,
  outboxPayloadValidator,
  outboxStatusValidator,
  overdueItemValidator,
  receiptOutcomeValidator,
  storedReminderOutcomeValidator,
  toolStatusValidator,
} from "./lib/validators";

/*
 * Identity: a user row is created by the server from the authenticated
 * identity. There is deliberately no role or owner field on users: roles come
 * from the server allowlist on each call. The one admin-set field is the
 * optional trustedLender badge flag (absent means false); only an admin
 * function writes it, and it grants no rights.
 *
 * Tools, borrow requests and the notification outbox are reserved here before
 * the lifecycle functions that use them. Dates are UTC YYYY-MM-DD strings.
 */
export default defineSchema({
  users: defineTable({
    issuer: v.string(),
    subject: v.string(),
    createdAt: v.number(),
    trustedLender: v.optional(v.boolean()),
  }).index("by_issuer_subject", ["issuer", "subject"]),

  // A listing is never deleted: removal sets status "removed" and removedAt.
  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: categoryValidator,
    condition: conditionValidator,
    description: v.string(),
    status: toolStatusValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    removedAt: v.optional(v.number()),
  })
    .index("by_status", ["status"])
    .index("by_owner", ["ownerId"])
    .index("by_status_category", ["status", "category"]),

  // toolNameAtRequest and categoryAtRequest are immutable snapshots that hold
  // no contact data. ownerId is copied from the tool by the server.
  borrowRequests: defineTable({
    toolId: v.id("tools"),
    borrowerId: v.id("users"),
    ownerId: v.id("users"),
    toolNameAtRequest: v.string(),
    categoryAtRequest: categoryValidator,
    startDate: v.string(),
    endDate: v.string(),
    status: borrowStatusValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    decidedAt: v.optional(v.number()),
    returnedAt: v.optional(v.number()),
  })
    .index("by_tool_status", ["toolId", "status"])
    .index("by_borrower", ["borrowerId"])
    // A borrower's open (pending) requests, for the pending-request limits. The start
    // date lets the limits leave out requests that have expired (start before today).
    .index("by_borrower_status", ["borrowerId", "status", "startDate"])
    .index("by_owner", ["ownerId"])
    .index("by_status_endDate", ["status", "endDate"]),

  // Durable outbox. An event is written in the same mutation as the state
  // change that causes it (convex/lib/outbox.ts); a signed endpoint delivers it
  // later. payload is the strict, allowlisted envelope of docs/automation-contract.md.
  // It is optional so rows written before it existed stay valid; every row the
  // enqueue helper writes has one. It holds ids and request details only, no
  // contact data.
  notificationOutbox: defineTable({
    eventId: v.string(),
    eventType: v.string(),
    entityId: v.string(),
    dedupeKey: v.string(),
    payload: v.optional(outboxPayloadValidator),
    status: outboxStatusValidator,
    attemptCount: v.number(),
    nextAttemptAt: v.number(),
    lastErrorCode: v.optional(v.string()),
    providerRef: v.optional(v.string()),
    leaseOwner: v.optional(v.string()),
    leaseToken: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_dedupeKey", ["dedupeKey"])
    .index("by_status_nextAttemptAt", ["status", "nextAttemptAt"])
    .index("by_eventId", ["eventId"])
    .index("by_status_leaseExpiresAt", ["status", "leaseExpiresAt"])
    // Lists exhausted events by the time they were exhausted (admin failure list).
    .index("by_status_updatedAt", ["status", "updatedAt"]),

  // Durable receipt of every write-back the signed endpoints accepted
  // (docs/automation-contract.md). One row per (operation, idempotencyKey):
  // Convex has no unique constraint, so the internal function reads
  // by_operation_key and inserts in one transaction, and two racing commands
  // conflict on that index read and are retried. canonicalPayloadHash is the
  // SHA-256 of the canonical request body: the same key with the same hash
  // replays the stored outcome, the same key with another hash is refused.
  // Only successful (200) outcomes are stored. No body, secret or contact data.
  // effectVersion is written for events.writeback receipts only: it says the
  // outbox row was changed (or already agreed) when the receipt was stored.
  // Receipts from before the dispatcher have none, so a replay applies the
  // command again instead of trusting a receipt that changed nothing.
  automationReceipts: defineTable({
    operation: automationOperationValidator,
    idempotencyKey: v.string(),
    eventId: v.string(),
    canonicalPayloadHash: v.string(),
    responseStatus: v.number(),
    outcome: receiptOutcomeValidator,
    createdAt: v.number(),
    effectVersion: v.optional(v.number()),
  })
    .index("by_operation_key", ["operation", "idempotencyKey"])
    .index("by_eventId", ["eventId"]),

  // The one overdue reminder allowed per loan per UTC day: one row per
  // (requestId, reminderDateUtc). reminderKey is derived by the server from
  // requestId and reminderDateUtc.
  // The row starts as outcome "reserved" when the overdue selection hands the loan
  // out, with reservedUntil (epoch ms) as the end of the reservation. The signed
  // reminder write-back turns that same row into sent, failed or skipped and clears
  // reservedUntil. A reserved row is not a delivered reminder: only sent, failed and
  // skipped are outcomes. receivedAt is when the row was last reserved or recorded.
  overdueReminders: defineTable({
    requestId: v.id("borrowRequests"),
    reminderDateUtc: v.string(),
    reminderKey: v.string(),
    outcome: storedReminderOutcomeValidator,
    receivedAt: v.number(),
    reservedUntil: v.optional(v.number()),
    providerRef: v.optional(v.string()),
    errorCode: v.optional(v.string()),
  })
    .index("by_request_date", ["requestId", "reminderDateUtc"])
    // The latest sent reminder of a loan is read through this index: requestId and
    // outcome are equality bounds and reminderDateUtc gives the order, so the lookup
    // reads one row whatever the loan's unsuccessful rows are.
    .index("by_request_outcome_date", ["requestId", "outcome", "reminderDateUtc"]),

  // The receipt of an overdue query, one row per event id (Convex has no unique
  // constraint: the internal function reads by_eventId and inserts in one
  // transaction, so two racing calls conflict on that read and one is retried).
  // It is written in the same transaction as the reservations the query made. A
  // repeat of the query with the same event id and the same canonicalPayloadHash
  // (the SHA-256 of the canonical request body) is answered with the stored page
  // and reserves nothing; the same event id with another hash is refused. Only a
  // query that was answered is stored. The items are those of the page, and a replay
  // checks each loan again. No request body, header or signature is stored.
  overdueQueryReceipts: defineTable({
    eventId: v.string(),
    canonicalPayloadHash: v.string(),
    reminderDateUtc: v.string(),
    items: v.array(overdueItemValidator),
    nextCursor: v.union(v.string(), v.null()),
    createdAt: v.number(),
  }).index("by_eventId", ["eventId"]),

  // Failures reported by the automation service's error workflow. Identifiers
  // and a stable error code only: never a secret, a payload or contact data.
  automationFailures: defineTable({
    eventId: v.string(),
    workflowId: v.optional(v.string()),
    executionId: v.optional(v.string()),
    failureClass: failureClassValidator,
    errorCode: v.string(),
    receivedAt: v.number(),
    correlationId: v.optional(v.string()),
  })
    .index("by_eventId", ["eventId"])
    .index("by_receivedAt", ["receivedAt"]),
});
