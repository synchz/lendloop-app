import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/*
 * Identity only. A user row is created by the server from the authenticated
 * identity. There is deliberately no role, owner or trusted field: roles come
 * from the server allowlist on each call.
 */
export default defineSchema({
  users: defineTable({
    issuer: v.string(),
    subject: v.string(),
    createdAt: v.number(),
  }).index("by_issuer_subject", ["issuer", "subject"]),
});
