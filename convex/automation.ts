import { internalActionGeneric, internalMutationGeneric, makeFunctionReference } from "convex/server";
import type { DataModelFromSchemaDefinition, DocumentByName, GenericMutationCtx } from "convex/server";
import type { GenericId, ObjectType } from "convex/values";

import {
  AUTOMATION_PATHS,
  checkEventWritebackState,
  checkReminderWriteback,
  decideReceipt,
  isSafeEventId,
  isSha256Hex,
  parseEventWriteback,
  parseFailureReport,
  parseReminderWriteback,
  reminderKeyFor,
  type EventWriteback,
  type FailureReport,
  type ReceiptOutcome,
  type ReminderWriteback,
} from "./domain/automationContract";
import { isOverdueOn, todayUtc } from "./domain/dates";
import {
  DISPATCH,
  EVENT_WRITEBACK_EFFECT_VERSION,
  FAILURE_CODES,
  LEASE_OWNER,
  classifyStatus,
  planAfterFailure,
  resolveWebhookUrl,
  retryAfterFor,
  safeFailureCode,
  statusFailureCode,
} from "./domain/dispatch";
import type { ErrorCode } from "./domain/errors";
import { validateEventPayload } from "./domain/events";
import {
  OVERDUE,
  buildOverdueItem,
  isOverdueLoan,
  isStillReservedBy,
  isValidClockValue,
  isValidPageLimit,
  issueOverdueCursor,
  readOverdueCursor,
  reminderDateFor,
  reservationDecision,
  reservationExpiry,
  type OverdueItem,
} from "./domain/overdue";
import { readWebhookSecret, signAutomationRequest } from "./lib/signatures";
import { applyAutomationCommandArgs, completeDeliveryArgs, reserveOverdueArgs } from "./lib/validators";
import type schema from "./schema";

/*
 * Internal functions behind the signed automation endpoints (convex/http.ts) and
 * the outbox dispatcher.
 *
 * Policy: internal only. Nothing here is a public function, and none is called by
 * the browser. The write-back functions are called by the HTTP layer, after it has
 * verified the signature, the timestamp window, the canonical form, the event
 * identity and the schema of the request (convex/lib/signatures.ts); even so, every
 * command is parsed again here by the same strict domain parsers. The dispatcher
 * functions are called only by the scheduler and the recovery sweep
 * (convex/crons.ts). No caller supplies an owner, role, trusted flag, availability
 * or overdue status, and nothing here reads an identity.
 *
 * Receipts and conflicts (applyCommand), per (operation, idempotency key):
 * - first use: the command is applied once and a receipt is stored, in the same
 *   transaction, with the SHA-256 of its canonical body. The answer is 200.
 * - same key and same body: the stored outcome is answered with 200 and nothing
 *   is applied again, so a retry after a timeout is safe. One exception: an
 *   events.writeback receipt with no effectVersion was written before the
 *   dispatcher existed and changed no row. It is applied again (the effect is
 *   idempotent), and the receipt is brought up to date only if that succeeds.
 * - same key and a different body: IDEMPOTENCY_KEY_REUSED (409). Nothing changes.
 * - a distinct command that conflicts with the state already recorded:
 *   CALLBACK_STATE_CONFLICT (409), for example a delivery write-back that would
 *   move a sent or exhausted event, or a second reminder for the same loan and
 *   day. Nothing changes and no receipt is stored, so the same command is
 *   evaluated again if it is retried.
 * Refusals are returned as values, not thrown, and carry a stable code only.
 * Convex has no unique constraint: two racing commands read the same
 * by_operation_key range and one of them conflicts and is retried, so the
 * receipt is unique per key.
 *
 * What is applied per operation:
 * - reminders.writeback: the reminder outcome row (overdueReminders). The
 *   overdue state is derived here from the stored end date and the server clock,
 *   never taken from n8n. This is also where the loan is rechecked: the stored
 *   request must still be approved (or returned on or after the reminder day). The
 *   row for (request, reminder date) is unique. If the overdue selection reserved
 *   the loan, that reserved row becomes the reported outcome (sent, failed or
 *   skipped) and its reservation expiry is cleared; with no row, the outcome is
 *   inserted. A row that already holds an outcome is final: a second reminder for
 *   the same loan and day is CALLBACK_STATE_CONFLICT whatever the first one's
 *   outcome.
 * - events.writeback: the outcome is applied to the outbox row (see
 *   applyEventWriteback).
 * - failures: one automationFailures row of ids and a stable error code, linked to
 *   the outbox event by its event id. It never changes the outbox row.
 * - reserveOverdue: the paginated overdue selection, which reserves each loan it
 *   returns and stores a receipt of the page under the request's event id, so a
 *   repeat of the same query is answered with the same page (see below).
 *
 * Delivery (docs/automation-contract.md, "Delivery"), rules in
 * convex/domain/dispatch.ts:
 * - claimBatch takes at most DISPATCH.BATCH_MAX due rows in one transaction, sets
 *   them delivering under a fresh opaque lease token for DISPATCH.LEASE_MS and
 *   counts the attempt. An expired lease is claimed again with the same event and
 *   the count kept; a row whose last allowed attempt never reported back is
 *   exhausted instead.
 * - dispatchPending (the only function that calls out) validates each claimed
 *   payload, signs it, posts it to n8n with a timeout and reports the result.
 * - completeDelivery applies a result only if the row is still delivering under the
 *   same token, so a late result from an old lease is ignored.
 * - sweepOutbox runs every 60 seconds and schedules a dispatch when work is due.
 * Rows hold a safe failure code only, never a response body, a header or exception
 * text. Nothing here logs.
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type WriteCtx = Pick<GenericMutationCtx<DataModel>, "db">;
type LoanDoc = DocumentByName<DataModel, "borrowRequests">;

// The generic function context is untyped; the schema-typed view is the same db.
function writeCtx(ctx: unknown): WriteCtx {
  return ctx as WriteCtx;
}

export type AutomationResult = { ok: true; outcome: ReceiptOutcome } | { ok: false; code: ErrorCode };

const refuse = (code: ErrorCode): AutomationResult => ({ ok: false, code });

type ParsedCommand =
  | { operation: "reminders.writeback"; payload: ReminderWriteback }
  | { operation: "events.writeback"; payload: EventWriteback }
  | { operation: "failures"; payload: FailureReport };

type RawCommand =
  | { operation: "reminders.writeback"; payload: unknown }
  | { operation: "events.writeback"; payload: unknown }
  | { operation: "failures"; payload: unknown };

function parseCommand(command: RawCommand): ParsedCommand | null {
  switch (command.operation) {
    case "reminders.writeback": {
      const parsed = parseReminderWriteback(command.payload);
      return parsed.ok ? { operation: command.operation, payload: parsed.value } : null;
    }
    case "events.writeback": {
      const parsed = parseEventWriteback(command.payload);
      return parsed.ok ? { operation: command.operation, payload: parsed.value } : null;
    }
    case "failures": {
      const parsed = parseFailureReport(command.payload);
      return parsed.ok ? { operation: command.operation, payload: parsed.value } : null;
    }
  }
}

type ReminderRow = Omit<DocumentByName<DataModel, "overdueReminders">, "_id" | "_creationTime">;

// The one place a reminder row is created, for a reservation and for a write-back
// that finds no reservation.
async function insertReminder(ctx: WriteCtx, row: ReminderRow): Promise<void> {
  await ctx.db.insert("overdueReminders", row);
}

async function applyReminder(ctx: WriteCtx, payload: ReminderWriteback, now: number): Promise<AutomationResult> {
  const requestId = ctx.db.normalizeId("borrowRequests", payload.requestId);
  if (requestId === null) return refuse("REQUEST_NOT_FOUND");
  const request = await ctx.db.get(requestId);
  if (request === null) return refuse("REQUEST_NOT_FOUND");
  const state = checkReminderWriteback({
    requestStatus: request.status,
    endDate: request.endDate,
    reminderDateUtc: payload.reminderDateUtc,
    today: todayUtc(now),
    returnedAt: request.returnedAt,
  });
  if (!state.ok) return refuse(state.code);
  const existing = await ctx.db
    .query("overdueReminders")
    .withIndex("by_request_date", (q) => q.eq("requestId", requestId).eq("reminderDateUtc", payload.reminderDateUtc))
    .first();
  // A row that already holds an outcome is final, whatever the new command says.
  if (existing !== null && existing.outcome !== "reserved") return refuse("CALLBACK_STATE_CONFLICT");
  const reported = {
    outcome: payload.outcome,
    receivedAt: now,
    ...(payload.providerRef === undefined ? {} : { providerRef: payload.providerRef }),
    ...(payload.errorCode === undefined ? {} : { errorCode: payload.errorCode }),
  };
  if (existing !== null) {
    // The reservation made when the loan was handed out becomes the outcome, on the
    // same row, so there is still one row for the loan and day.
    await ctx.db.patch(existing._id, { ...reported, reservedUntil: undefined });
  } else {
    await insertReminder(ctx, {
      requestId,
      reminderDateUtc: payload.reminderDateUtc,
      reminderKey: reminderKeyFor(requestId, payload.reminderDateUtc),
      ...reported,
    });
  }
  return { ok: true, outcome: "recorded" };
}

// Removes the lease fields from a row.
const LEASE_CLEARED = { leaseOwner: undefined, leaseToken: undefined, leaseExpiresAt: undefined };

/*
 * The signed callback from n8n applies the outcome to the outbox row.
 *
 * Lease rule: the callback carries no lease token. n8n never holds one (the
 * outbound body is the event only, and the contract body has no such field), so
 * the callback is authenticated by its signature and acts on the event named by
 * its event id. It applies to a pending or delivering row whatever the lease says,
 * and clears the lease, so the worker that was in flight is fenced out: its later
 * result carries a token the row no longer holds.
 *
 * Terminal rows (sent, exhausted) are never moved. A distinct command that
 * disagrees is CALLBACK_STATE_CONFLICT; one that agrees is accepted and changes
 * nothing, except that a sent row may learn a provider reference it did not have.
 *
 * On a pending or delivering row:
 * - sent: the row is sent.
 * - exhausted: the row is exhausted with the reported code.
 * - failed: the code is recorded. A delivering row is treated as one failed
 *   attempt (retry with backoff, or exhausted after the fifth); a pending row has
 *   no attempt in flight, so only the code is recorded.
 * Every command answers "accepted". The code is checked again by safeFailureCode,
 * so only a stable code is stored.
 */
async function applyEventWriteback(ctx: WriteCtx, payload: EventWriteback, now: number): Promise<AutomationResult> {
  const row = await ctx.db
    .query("notificationOutbox")
    .withIndex("by_eventId", (q) => q.eq("eventId", payload.eventId))
    .first();
  if (row === null) return refuse("EVENT_NOT_FOUND");
  const state = checkEventWritebackState(row.status, payload.outcome);
  if (!state.ok) return refuse(state.code);

  if (row.status === "sent" || row.status === "exhausted") {
    if (row.status === "sent" && row.providerRef === undefined && payload.providerRef !== undefined) {
      await ctx.db.patch(row._id, { providerRef: payload.providerRef, updatedAt: now });
    }
    return { ok: true, outcome: "accepted" };
  }

  const code = safeFailureCode(payload.errorCode);
  switch (payload.outcome) {
    case "sent":
      await ctx.db.patch(row._id, {
        status: "sent",
        ...(payload.providerRef === undefined ? {} : { providerRef: payload.providerRef }),
        ...LEASE_CLEARED,
        updatedAt: now,
      });
      break;
    case "exhausted":
      await ctx.db.patch(row._id, { status: "exhausted", lastErrorCode: code, ...LEASE_CLEARED, updatedAt: now });
      break;
    case "failed": {
      if (row.status === "pending") {
        await ctx.db.patch(row._id, { lastErrorCode: code, updatedAt: now });
        break;
      }
      const plan = planAfterFailure({
        eventId: row.eventId,
        attemptCount: row.attemptCount,
        now,
        retryable: true,
        code,
      });
      await ctx.db.patch(row._id, { ...plan, ...LEASE_CLEARED, updatedAt: now });
      break;
    }
  }
  return { ok: true, outcome: "accepted" };
}

async function applyFailure(ctx: WriteCtx, payload: FailureReport, now: number): Promise<AutomationResult> {
  await ctx.db.insert("automationFailures", {
    eventId: payload.eventId,
    failureClass: payload.failureClass,
    errorCode: payload.errorCode,
    receivedAt: now,
    ...(payload.workflowId === undefined ? {} : { workflowId: payload.workflowId }),
    ...(payload.executionId === undefined ? {} : { executionId: payload.executionId }),
    ...(payload.correlationId === undefined ? {} : { correlationId: payload.correlationId }),
  });
  return { ok: true, outcome: "recorded" };
}

async function applyOnce(ctx: WriteCtx, command: ParsedCommand, now: number): Promise<AutomationResult> {
  switch (command.operation) {
    case "reminders.writeback":
      return applyReminder(ctx, command.payload, now);
    case "events.writeback":
      return applyEventWriteback(ctx, command.payload, now);
    case "failures":
      return applyFailure(ctx, command.payload, now);
  }
}

export const applyCommand = internalMutationGeneric({
  args: applyAutomationCommandArgs,
  handler: async (ctx, args): Promise<AutomationResult> => {
    const c = writeCtx(ctx);
    if (!isSha256Hex(args.canonicalPayloadHash)) return refuse("INVALID_PAYLOAD");
    const command = parseCommand(args.command);
    if (command === null) return refuse("INVALID_PAYLOAD");

    const now = Date.now();
    const { operation, payload } = command;
    const existing = await c.db
      .query("automationReceipts")
      .withIndex("by_operation_key", (q) => q.eq("operation", operation).eq("idempotencyKey", payload.idempotencyKey))
      .first();

    const decision = decideReceipt(existing, args.canonicalPayloadHash);
    if (decision === "reused") return refuse("IDEMPOTENCY_KEY_REUSED");
    if (decision === "replay" && existing !== null) {
      const effectApplied =
        operation !== "events.writeback" || (existing.effectVersion ?? 0) >= EVENT_WRITEBACK_EFFECT_VERSION;
      if (effectApplied) return { ok: true, outcome: existing.outcome };
      // A receipt from before the dispatcher: it changed nothing, so it cannot
      // stand for the command. Apply the command now; it is idempotent.
      const reapplied = await applyOnce(c, command, now);
      if (!reapplied.ok) return reapplied;
      await c.db.patch(existing._id, { effectVersion: EVENT_WRITEBACK_EFFECT_VERSION, outcome: reapplied.outcome });
      return reapplied;
    }

    const applied = await applyOnce(c, command, now);
    if (!applied.ok) return applied;
    await c.db.insert("automationReceipts", {
      operation,
      idempotencyKey: payload.idempotencyKey,
      eventId: payload.eventId,
      canonicalPayloadHash: args.canonicalPayloadHash,
      responseStatus: 200,
      outcome: applied.outcome,
      createdAt: now,
      ...(operation === "events.writeback" ? { effectVersion: EVENT_WRITEBACK_EFFECT_VERSION } : {}),
    });
    return applied;
  },
});

export type OverdueQueryPage = {
  schemaVersion: 1;
  // The server's UTC date. n8n never supplies it.
  reminderDateUtc: string;
  items: OverdueItem[];
  nextCursor: string | null;
};

export type OverdueQueryResult = { ok: true; page: OverdueQueryPage } | { ok: false; code: ErrorCode };

type QueryReceiptRow = Omit<DocumentByName<DataModel, "overdueQueryReceipts">, "_id" | "_creationTime">;

// The one place a query receipt is created.
async function insertQueryReceipt(ctx: WriteCtx, row: QueryReceiptRow): Promise<void> {
  await ctx.db.insert("overdueQueryReceipts", row);
}

/*
 * The answer to a repeat of a query that was already answered (same event id, same
 * body): the stored page, with the date, the items and the next cursor it had. Each
 * stored loan is read again, and one that is no longer an approved loan overdue on the
 * page's date is left out (a returned loan, for example, or one that was deleted). A
 * loan is also left out unless its reminder row is still reserved by that query
 * (isStillReservedBy at the passed time): once the reservation has ended, an outcome
 * was recorded, or a later query took the loan over, a late replay does not hand the
 * loan out again. The cursor is kept as it was stored. This writes nothing: no
 * reservation is made, renewed or extended, and no receipt is stored, so a retry never
 * changes which loans are held.
 */
async function replayOverdue(
  ctx: WriteCtx,
  receipt: DocumentByName<DataModel, "overdueQueryReceipts">,
  nowMs: number,
): Promise<OverdueQueryResult> {
  const items: OverdueItem[] = [];
  for (const item of receipt.items) {
    const id = ctx.db.normalizeId("borrowRequests", item.requestId);
    if (id === null) continue;
    const loan = await ctx.db.get(id);
    if (loan === null || !isOverdueLoan(loan, receipt.reminderDateUtc)) continue;
    const row = await ctx.db
      .query("overdueReminders")
      .withIndex("by_request_date", (q) => q.eq("requestId", id).eq("reminderDateUtc", receipt.reminderDateUtc))
      .first();
    if (!isStillReservedBy(row, receipt.createdAt, nowMs)) continue;
    items.push({
      reminderKey: item.reminderKey,
      requestId: item.requestId,
      toolName: item.toolName,
      endDate: item.endDate,
      recipientUserId: item.recipientUserId,
    });
  }
  return {
    ok: true,
    page: { schemaVersion: 1, reminderDateUtc: receipt.reminderDateUtc, items, nextCursor: receipt.nextCursor },
  };
}

// Where a page starts: just after this loan in the order (end date, creation time).
type ScanPosition = { endDate: string; creationTime: number };

/*
 * The position the cursor names. It comes from the stored request, not from the
 * cursor text, so a request that has since been returned or reminded still marks
 * the same place. Null when the request id names no borrow request, or names a
 * request that no longer exists. (Whether the cursor is one this server issued,
 * and for which date, is checked before this.)
 */
async function resolveCursor(ctx: WriteCtx, requestId: string): Promise<ScanPosition | null> {
  const id = ctx.db.normalizeId("borrowRequests", requestId);
  if (id === null) return null;
  const row = await ctx.db.get(id);
  return row === null ? null : { endDate: row.endDate, creationTime: row._creationTime };
}

/*
 * Reads up to `size` approved loans whose end date is before `today`, after the
 * given position, in the order (end date, creation time). The order is the order
 * of the index by_status_endDate (status, endDate, then creation time), so it does
 * not change while nothing changes and a cursor can resume it exactly: first the
 * rest of the end date the cursor stopped on, then the later end dates. A loan that
 * is returned, pending or declined is not in the "approved" range at all.
 */
async function readOverdueCandidates(ctx: WriteCtx, today: string, after: ScanPosition | null, size: number) {
  const rows: LoanDoc[] = [];
  if (after !== null) {
    // Nothing at or after today is overdue, so there is nothing after this position.
    if (!isOverdueOn(after.endDate, today)) return rows;
    const sameDay = await ctx.db
      .query("borrowRequests")
      .withIndex("by_status_endDate", (q) =>
        q.eq("status", "approved").eq("endDate", after.endDate).gt("_creationTime", after.creationTime),
      )
      .take(size);
    rows.push(...sameDay);
  }
  if (rows.length < size) {
    const later = await ctx.db
      .query("borrowRequests")
      .withIndex("by_status_endDate", (q) =>
        after === null
          ? q.eq("status", "approved").lt("endDate", today)
          : q.eq("status", "approved").gt("endDate", after.endDate).lt("endDate", today),
      )
      .take(size - rows.length);
    rows.push(...later);
  }
  return rows;
}

/*
 * The overdue selection behind POST /api/automation/v1/overdue/query. It selects
 * and reserves in one transaction, so two overlapping runs cannot both be handed
 * the same loan while a reservation is valid.
 *
 * Policy: internal only, called by the signed HTTP route after the signature,
 * canonical form and schema have been checked. n8n supplies a page size and a
 * cursor, never a date, a time, a status or an owner. The server clock is read by
 * the HTTP action and passed in as `nowMs` (this function never reads a clock, and
 * it is a mutation, not a cached query). Overdue status is derived here
 * (isOverdueLoan) from the stored request status and end date and the UTC date of
 * `nowMs`.
 *
 * What is returned: approved loans with an end date before the reminder date,
 * oldest end date first (ties in creation order), and each one returned is reserved
 * for the reminder date by an overdueReminders row with outcome "reserved" and
 * reservedUntil = nowMs + OVERDUE.RESERVATION_MS. A loan is not returned when its
 * row for the date is a reservation that has not ended (it ends at reservedUntil
 * exactly) or holds a recorded outcome (sent, failed or skipped, so a failed
 * reminder is not offered again the same day). An ended reservation with no outcome
 * is reserved again by moving its expiry on the same row, so there is one row per
 * loan and day. Each item holds only the fields of OverdueItem. A loan returned
 * after it was listed is caught again by the write-back, which rechecks the stored
 * request.
 *
 * Paging: `limit` is 1..100 and the cursor names the last loan the previous page
 * looked at, with the reminder date of the run. One page reads at most
 * OVERDUE.SCAN_MAX loans, so when many loans were already handled a page can hold
 * fewer items than asked (even none) and still carry a cursor; the caller keeps
 * asking until the cursor is null. A page that ends exactly at the last loan has no
 * cursor. A cursor issued for another UTC date is refused, so one run keeps one
 * reminder date. A bad limit, a cursor this server did not issue, a cursor for
 * another date, or a cursor that names no borrow request is INVALID_PAYLOAD (the
 * contract's code for a malformed field), returned as a value; nothing is reserved
 * then. A clock value that is not a time, an event id that is not a safe id or a
 * body hash that is not SHA-256 hex is INTERNAL_ERROR: the caller is the server.
 *
 * Idempotency by event id (Decision 0017): the HTTP action passes the verified event
 * id of the request (the same as its header) and the SHA-256 of its canonical body.
 * The receipt for the event id is read before anything else is. With the same hash
 * the stored page is answered again (replayOverdue) and nothing is reserved, renewed
 * or stored, so a retry after a lost response gets the same loans and a replayed
 * request holds back no more. With another hash the call is IDEMPOTENCY_KEY_REUSED
 * and nothing changes. With no receipt the selection runs, and the receipt (hash,
 * date, items and next cursor) is stored in this same transaction as the
 * reservations. A refused call stores no receipt, so its event id is still unused.
 */
export const reserveOverdue = internalMutationGeneric({
  args: reserveOverdueArgs,
  handler: async (ctx, args): Promise<OverdueQueryResult> => {
    const c = writeCtx(ctx);
    if (!isValidPageLimit(args.limit)) return { ok: false, code: "INVALID_PAYLOAD" };
    if (!isValidClockValue(args.nowMs)) return { ok: false, code: "INTERNAL_ERROR" };
    if (!isSafeEventId(args.eventId)) return { ok: false, code: "INTERNAL_ERROR" };
    if (!isSha256Hex(args.canonicalPayloadHash)) return { ok: false, code: "INTERNAL_ERROR" };

    // A repeat of a query that was answered gets the stored page and changes nothing;
    // the same event id with another body is refused. Nothing below runs for either.
    const receipt = await c.db
      .query("overdueQueryReceipts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .first();
    const decision = decideReceipt(receipt, args.canonicalPayloadHash);
    if (decision === "reused") return { ok: false, code: "IDEMPOTENCY_KEY_REUSED" };
    if (decision === "replay" && receipt !== null) return replayOverdue(c, receipt, args.nowMs);

    const now = args.nowMs;
    const today = reminderDateFor(now);
    let after: ScanPosition | null = null;
    if (args.cursor !== undefined) {
      const issued = readOverdueCursor(args.cursor);
      if (issued === null || issued.reminderDateUtc !== today) return { ok: false, code: "INVALID_PAYLOAD" };
      after = await resolveCursor(c, issued.requestId);
      if (after === null) return { ok: false, code: "INVALID_PAYLOAD" };
    }

    const candidates = await readOverdueCandidates(c, today, after, OVERDUE.SCAN_MAX);
    const items: OverdueItem[] = [];
    let lastLooked = -1;
    for (let index = 0; index < candidates.length; index += 1) {
      const loan = candidates[index];
      lastLooked = index;
      if (!isOverdueLoan(loan, today)) continue;
      const item = buildOverdueItem(loan, today);
      if (item === null) continue;
      const row = await c.db
        .query("overdueReminders")
        .withIndex("by_request_date", (q) => q.eq("requestId", loan._id).eq("reminderDateUtc", today))
        .first();
      const decision = reservationDecision(row, now);
      if (decision === "skip") continue;
      if (row === null) {
        await insertReminder(c, {
          requestId: loan._id,
          reminderDateUtc: today,
          reminderKey: item.reminderKey,
          outcome: "reserved",
          receivedAt: now,
          reservedUntil: reservationExpiry(now),
        });
      } else {
        await c.db.patch(row._id, { receivedAt: now, reservedUntil: reservationExpiry(now) });
      }
      items.push(item);
      if (items.length >= args.limit) break;
    }

    // More may follow when the page stopped early, or when the scan was full.
    const more = lastLooked >= 0 && (lastLooked < candidates.length - 1 || candidates.length >= OVERDUE.SCAN_MAX);
    let nextCursor: string | null = null;
    if (more) {
      nextCursor = issueOverdueCursor(candidates[lastLooked]._id, today);
      // Never the case for a Convex id. Thrown, not returned, so that the
      // reservations made above are rolled back with the failed call.
      if (nextCursor === null) throw new Error("cursor_unavailable");
    }
    // The receipt is stored with the reservations above, in this transaction, so a
    // page that was handed out always has one, and a failed call has neither.
    await insertQueryReceipt(c, {
      eventId: args.eventId,
      canonicalPayloadHash: args.canonicalPayloadHash,
      reminderDateUtc: today,
      items,
      nextCursor,
      createdAt: now,
    });
    const page: OverdueQueryPage = { schemaVersion: 1, reminderDateUtc: today, items, nextCursor };
    return { ok: true, page };
  },
});

/* ---------- delivery: claim, lease and completion ---------- */

export type ClaimedEvent = {
  outboxId: GenericId<"notificationOutbox">;
  eventId: string;
  eventType: string;
  // The stored payload, untrusted: the dispatcher validates it before it sends.
  payload?: unknown;
  leaseToken: string;
  // The attempt number this claim stands for.
  attemptCount: number;
};

export type ClaimResult = { events: ClaimedEvent[]; moreDue: boolean };

export type CompletionStatus = "sent" | "pending" | "exhausted" | "ignored";

// The one use of randomness: an opaque lease token, 64 hex characters.
function newLeaseToken(): string {
  return `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, "");
}

// The first pending row that is due, or the first delivering row whose lease has
// expired. Both are due work.
async function hasDueWork(ctx: WriteCtx, now: number): Promise<boolean> {
  const expired = await ctx.db
    .query("notificationOutbox")
    .withIndex("by_status_leaseExpiresAt", (q) => q.eq("status", "delivering").lte("leaseExpiresAt", now))
    .first();
  if (expired !== null) return true;
  const due = await ctx.db
    .query("notificationOutbox")
    .withIndex("by_status_nextAttemptAt", (q) => q.eq("status", "pending").lte("nextAttemptAt", now))
    .first();
  return due !== null;
}

/*
 * Claims a bounded batch of due rows, atomically (one transaction): pending rows
 * whose next attempt time has come, and delivering rows whose lease has expired.
 * Each claimed row becomes delivering under a fresh token with a lease of
 * DISPATCH.LEASE_MS, and the attempt is counted. A reclaim keeps the count and the
 * event; it creates nothing. A row that has already used its last attempt (its
 * worker never reported back) is exhausted with LEASE_EXPIRED instead of being
 * tried a sixth time. Expired leases are taken first: they are the oldest work.
 */
export const claimBatch = internalMutationGeneric({
  args: {},
  handler: async (ctx): Promise<ClaimResult> => {
    const c = writeCtx(ctx);
    const now = Date.now();
    const expired = await c.db
      .query("notificationOutbox")
      .withIndex("by_status_leaseExpiresAt", (q) => q.eq("status", "delivering").lte("leaseExpiresAt", now))
      .take(DISPATCH.BATCH_MAX);
    const due = await c.db
      .query("notificationOutbox")
      .withIndex("by_status_nextAttemptAt", (q) => q.eq("status", "pending").lte("nextAttemptAt", now))
      .take(DISPATCH.BATCH_MAX);

    const events: ClaimedEvent[] = [];
    for (const row of [...expired, ...due].slice(0, DISPATCH.BATCH_MAX)) {
      if (row.attemptCount >= DISPATCH.MAX_ATTEMPTS) {
        await c.db.patch(row._id, {
          status: "exhausted",
          lastErrorCode: FAILURE_CODES.LEASE_EXPIRED,
          ...LEASE_CLEARED,
          updatedAt: now,
        });
        continue;
      }
      const leaseToken = newLeaseToken();
      const attemptCount = row.attemptCount + 1;
      await c.db.patch(row._id, {
        status: "delivering",
        leaseOwner: LEASE_OWNER,
        leaseToken,
        leaseExpiresAt: now + DISPATCH.LEASE_MS,
        attemptCount,
        updatedAt: now,
      });
      events.push({
        outboxId: row._id,
        eventId: row.eventId,
        eventType: row.eventType,
        ...(row.payload === undefined ? {} : { payload: row.payload }),
        leaseToken,
        attemptCount,
      });
    }
    return { events, moreDue: await hasDueWork(c, now) };
  },
});

/*
 * Applies the result of one delivery attempt, fenced: only if the row is still
 * delivering under the token the worker was given. A late result from an old
 * lease, a result for a row that moved on (sent, exhausted, released or claimed
 * again) and a result for a row that no longer exists are ignored and change
 * nothing. A worker whose lease has expired but whose row nobody has claimed may
 * still finish it.
 *
 * - sent: the row is sent.
 * - retry: pending with a delayed next attempt (backoff, or Retry-After), lease
 *   cleared, or exhausted when this was the fifth attempt.
 * - permanent: exhausted at once.
 * - unconfigured: back to pending without counting the attempt, to be tried again
 *   after DISPATCH.CONFIG_RETRY_MS. The row is not exhausted: a missing setting is
 *   not a failure of the event.
 */
export const completeDelivery = internalMutationGeneric({
  args: completeDeliveryArgs,
  handler: async (ctx, args): Promise<CompletionStatus> => {
    const c = writeCtx(ctx);
    const row = await c.db.get(args.outboxId);
    if (row === null || row.status !== "delivering" || row.leaseToken === undefined || row.leaseToken !== args.leaseToken) {
      return "ignored";
    }
    const now = Date.now();
    const result = args.result;

    if (result.kind === "sent") {
      await c.db.patch(row._id, { status: "sent", ...LEASE_CLEARED, updatedAt: now });
      return "sent";
    }
    if (result.kind === "unconfigured") {
      await c.db.patch(row._id, {
        status: "pending",
        attemptCount: Math.max(0, row.attemptCount - 1),
        nextAttemptAt: now + DISPATCH.CONFIG_RETRY_MS,
        lastErrorCode: FAILURE_CODES.NOT_CONFIGURED,
        ...LEASE_CLEARED,
        updatedAt: now,
      });
      return "pending";
    }
    const plan = planAfterFailure({
      eventId: row.eventId,
      attemptCount: row.attemptCount,
      now,
      retryable: result.kind === "retry",
      code: result.code,
      retryAfterMs: result.kind === "retry" ? result.retryAfterMs : null,
    });
    await c.db.patch(row._id, { ...plan, ...LEASE_CLEARED, updatedAt: now });
    return plan.status;
  },
});

/* ---------- delivery: the dispatcher ---------- */

export type DispatchSummary = {
  claimed: number;
  sent: number;
  retried: number;
  exhausted: number;
  // Rows put back untouched because the address or the secret is not set.
  released: number;
  // Results that arrived after the lease was lost.
  ignored: number;
};

type DeliveryResult = ObjectType<typeof completeDeliveryArgs>["result"];

type NoArgs = Record<string, never>;

const claimBatchRef = makeFunctionReference<"mutation", NoArgs, ClaimResult>("automation:claimBatch");
const completeDeliveryRef = makeFunctionReference<
  "mutation",
  ObjectType<typeof completeDeliveryArgs>,
  CompletionStatus
>("automation:completeDelivery");
const dispatchPendingRef = makeFunctionReference<"action", NoArgs, DispatchSummary>("automation:dispatchPending");

type DispatchConfig = { url: string; secret: string };

// The address comes from N8N_WEBHOOK_URL and the secret from the signature helper.
// Either missing or unusable means "not configured": nothing is sent.
function readDispatchConfig(): DispatchConfig | null {
  const url = resolveWebhookUrl(process.env.N8N_WEBHOOK_URL);
  const secret = readWebhookSecret();
  return url === null || secret === null ? null : { url, secret };
}

const permanent = (code: string): DeliveryResult => ({ kind: "permanent", code });

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

// The answer is not read: it is never stored, so there is no reason to hold it.
async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Nothing to do: the status is already known.
  }
}

/*
 * Sends one claimed event and says what came of it. The stored payload is
 * untrusted: it is validated against the contract, and must be the event the row
 * says it is, before anything is signed. The body sent is the validated payload as
 * canonical JSON, the same on every attempt, so a retry after a timeout carries
 * the same event id and idempotency key; only the timestamp and signature change.
 */
async function deliver(config: DispatchConfig, event: ClaimedEvent): Promise<DeliveryResult> {
  const checked = validateEventPayload(event.payload);
  if (!checked.ok) return permanent(FAILURE_CODES.PAYLOAD_INVALID);
  const payload = checked.value;
  if (payload.eventId !== event.eventId || payload.eventType !== event.eventType) {
    return permanent(FAILURE_CODES.PAYLOAD_INVALID);
  }

  const signed = await signAutomationRequest({
    secret: config.secret,
    timestampSeconds: Math.floor(Date.now() / 1000),
    eventId: payload.eventId,
    method: "POST",
    path: AUTOMATION_PATHS.n8nEvents,
    body: payload,
  });
  if (!signed.ok) return permanent(FAILURE_CODES.SIGNING_FAILED);

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, DISPATCH.REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(config.url, {
      method: "POST",
      headers: signed.value.headers,
      body: signed.value.body,
      redirect: "manual",
      signal: controller.signal,
    });
    const status = response.status;
    const retryAfterMs = retryAfterFor(status, response.headers.get("retry-after"), Date.now());
    await discardBody(response);
    switch (classifyStatus(status)) {
      case "sent":
        return { kind: "sent" };
      case "retryable":
        return {
          kind: "retry",
          code: statusFailureCode(status),
          ...(retryAfterMs === null ? {} : { retryAfterMs }),
        };
      case "permanent":
        return permanent(statusFailureCode(status));
    }
  } catch (error) {
    // A timeout and a network failure are both retried. Nothing about the error,
    // not its message, is kept.
    return { kind: "retry", code: timedOut || isAbortError(error) ? FAILURE_CODES.TIMEOUT : FAILURE_CODES.NETWORK };
  } finally {
    clearTimeout(timer);
  }
}

// An unexpected failure of the dispatcher itself is an unknown class: permanent.
async function resultFor(config: DispatchConfig | null, event: ClaimedEvent): Promise<DeliveryResult> {
  if (config === null) return { kind: "unconfigured" };
  try {
    return await deliver(config, event);
  } catch {
    return permanent(FAILURE_CODES.UNKNOWN);
  }
}

/*
 * Delivers one batch. Claims at most DISPATCH.BATCH_MAX rows, sends them one after
 * the other (ten requests of at most DISPATCH.REQUEST_TIMEOUT_MS each fit inside
 * one lease), and reports each result as soon as it is known, so a crash loses at
 * most the request in flight. If the batch was full and more is due, it schedules
 * the next batch at once; otherwise the 60 second sweep picks up retries as they
 * fall due. It never logs, and never returns a payload, a header or a secret.
 */
export const dispatchPending = internalActionGeneric({
  args: {},
  handler: async (ctx): Promise<DispatchSummary> => {
    const summary: DispatchSummary = { claimed: 0, sent: 0, retried: 0, exhausted: 0, released: 0, ignored: 0 };
    const claim = await ctx.runMutation(claimBatchRef, {});
    summary.claimed = claim.events.length;

    if (claim.events.length > 0) {
      const config = readDispatchConfig();
      for (const event of claim.events) {
        const result = await resultFor(config, event);
        const status = await ctx.runMutation(completeDeliveryRef, {
          outboxId: event.outboxId,
          leaseToken: event.leaseToken,
          result,
        });
        if (status === "sent") summary.sent += 1;
        else if (status === "exhausted") summary.exhausted += 1;
        else if (status === "ignored") summary.ignored += 1;
        else if (result.kind === "unconfigured") summary.released += 1;
        else summary.retried += 1;
      }
    }

    if (claim.moreDue) await ctx.scheduler.runAfter(0, dispatchPendingRef, {});
    return summary;
  },
});

/*
 * The recovery sweep, run every 60 seconds by convex/crons.ts. A delivering row
 * whose lease has expired is due work by definition (claimBatch takes it), so the
 * sweep only has to notice due work and schedule a dispatch. It changes no row. It
 * is what delivers a retry whose wait is over and what recovers a row whose worker
 * died.
 */
export const sweepOutbox = internalMutationGeneric({
  args: {},
  handler: async (ctx): Promise<{ scheduled: boolean }> => {
    if (!(await hasDueWork(writeCtx(ctx), Date.now()))) return { scheduled: false };
    await ctx.scheduler.runAfter(0, dispatchPendingRef, {});
    return { scheduled: true };
  },
});
