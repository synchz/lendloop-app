import type { DataModelFromSchemaDefinition, GenericMutationCtx } from "convex/server";
import type { GenericId } from "convex/values";

import { buildEventPayload, isOutboxEventType, type OutboxEventType } from "../domain/events";
import type schema from "../schema";
import { throwDomainError } from "./validators";

/*
 * Durable event insertion.
 *
 * A lifecycle mutation calls enqueueOutboxEvent after it has changed the borrow
 * request, in the same mutation. The row is written in that transaction, so the
 * state change and its event are committed together or not at all, and a
 * failure after this call rolls the event back with everything else.
 *
 * Policy: internal helper, not a public function. It takes the id of the borrow
 * request, never a request document, ids or contact data from a client. It loads
 * the stored row itself with ctx.db.get, which in a mutation sees the caller's
 * own earlier update in the same transaction, and refuses a missing row. The
 * recipient, event id, dedupe key and payload are all derived from that stored
 * row by convex/domain/events.ts, so nothing the caller holds in memory can
 * reach the event.
 *
 * This helper does no network call, no scheduling and no delivery. The
 * dispatcher (convex/automation.ts) claims pending rows later and sends them.
 *
 * The caller supplies the time so that one mutation uses one clock reading for
 * its own timestamps and for the event.
 *
 * Repeats: if a row with the same dedupe key exists, nothing is written and the
 * existing row is returned, whatever its delivery status. Two mutations racing
 * on the same key conflict on the index read and one of them retries.
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;

export type OutboxCtx = Pick<GenericMutationCtx<DataModel>, "db">;

export type EnqueueInput = {
  eventType: OutboxEventType;
  // The borrow request whose transition is being recorded. Its stored row, as
  // it is after the transition, is the only source of the event.
  requestId: GenericId<"borrowRequests">;
  // Epoch milliseconds, an integer.
  now: number;
};

export type EnqueueResult = {
  // False when the same transition was already enqueued.
  inserted: boolean;
  outboxId: GenericId<"notificationOutbox">;
  eventId: string;
  dedupeKey: string;
};

export async function enqueueOutboxEvent(ctx: OutboxCtx, input: EnqueueInput): Promise<EnqueueResult> {
  const { eventType, now } = input;
  if (!isOutboxEventType(eventType) || typeof input.requestId !== "string") {
    return throwDomainError("VALIDATION_ERROR");
  }
  const requestId = ctx.db.normalizeId("borrowRequests", input.requestId);
  if (requestId === null) return throwDomainError("VALIDATION_ERROR");
  const request = await ctx.db.get(requestId);
  if (request === null) return throwDomainError("VALIDATION_ERROR");

  const built = buildEventPayload({
    eventType,
    occurredAt: now,
    request: {
      id: request._id,
      toolName: request.toolNameAtRequest,
      category: request.categoryAtRequest,
      startDate: request.startDate,
      endDate: request.endDate,
      status: request.status,
    },
    parties: { ownerId: request.ownerId, borrowerId: request.borrowerId },
  });
  if (!built.ok) return throwDomainError(built.code);
  const payload = built.value;

  const existing = await ctx.db
    .query("notificationOutbox")
    .withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", payload.idempotencyKey))
    .first();
  if (existing !== null) {
    return { inserted: false, outboxId: existing._id, eventId: existing.eventId, dedupeKey: existing.dedupeKey };
  }

  const outboxId = await ctx.db.insert("notificationOutbox", {
    eventId: payload.eventId,
    eventType: payload.eventType,
    entityId: payload.request.id,
    dedupeKey: payload.idempotencyKey,
    payload,
    status: "pending",
    attemptCount: 0,
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return { inserted: true, outboxId, eventId: payload.eventId, dedupeKey: payload.idempotencyKey };
}
