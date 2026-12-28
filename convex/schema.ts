import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

import {
  borrowStatusValidator,
  categoryValidator,
  conditionValidator,
  outboxPayloadValidator,
  outboxStatusValidator,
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
    .index("by_status_leaseExpiresAt", ["status", "leaseExpiresAt"]),
});
