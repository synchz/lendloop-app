import { internalMutationGeneric, internalQueryGeneric } from "convex/server";
import type { DataModelFromSchemaDefinition, GenericMutationCtx } from "convex/server";

import {
  checkEventWritebackState,
  checkReminderWriteback,
  decideReceipt,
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
import { todayUtc } from "./domain/dates";
import type { ErrorCode } from "./domain/errors";
import { applyAutomationCommandArgs, overdueQueryArgs } from "./lib/validators";
import type schema from "./schema";

/*
 * Internal functions behind the signed automation endpoints (convex/http.ts).
 *
 * Policy: internal only. Nothing here is a public function, and none is called by
 * the browser. The only caller is the HTTP layer, after it has verified the
 * signature, the timestamp window, the canonical form, the event identity and the
 * schema of the request (convex/lib/signatures.ts). Even so, every command is
 * parsed again here by the same strict domain parsers, so a command cannot carry
 * an unlisted key, a value outside its allowlist or an overlong value.
 *
 * Receipts and conflicts (applyCommand), per (operation, idempotency key):
 * - first use: the command is applied once and a receipt is stored, in the same
 *   transaction, with the SHA-256 of its canonical body. The answer is 200.
 * - same key and same body: the stored outcome is answered with 200 and nothing
 *   is applied again, so a retry after a timeout is safe.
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
 * What is applied per operation in this version:
 * - reminders.writeback: the reminder outcome row (overdueReminders). The
 *   overdue state is derived here from the stored end date and the server clock,
 *   never taken from n8n. The reminder workflow and its retry rules come with the
 *   overdue task.
 * - events.writeback: the command is validated and receipted, and a move out of a
 *   terminal state is refused. The outbox row itself is not changed here: leases,
 *   attempts and retry timing belong to the dispatcher task, which replaces
 *   applyEventWriteback.
 * - failures: one automationFailures row of ids and a stable error code.
 * - overdueQuery: the paginated contract response with no items yet; the overdue
 *   selection belongs to the overdue task.
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type WriteCtx = Pick<GenericMutationCtx<DataModel>, "db">;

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
  if (existing !== null) return refuse("CALLBACK_STATE_CONFLICT");
  await ctx.db.insert("overdueReminders", {
    requestId,
    reminderDateUtc: payload.reminderDateUtc,
    reminderKey: reminderKeyFor(requestId, payload.reminderDateUtc),
    outcome: payload.outcome,
    receivedAt: now,
    ...(payload.providerRef === undefined ? {} : { providerRef: payload.providerRef }),
    ...(payload.errorCode === undefined ? {} : { errorCode: payload.errorCode }),
  });
  return { ok: true, outcome: "recorded" };
}

// Seam for the dispatcher task: it validates the command against the stored event
// and refuses a move out of a terminal state. It does not change the outbox row.
async function applyEventWriteback(ctx: WriteCtx, payload: EventWriteback): Promise<AutomationResult> {
  const row = await ctx.db
    .query("notificationOutbox")
    .withIndex("by_eventId", (q) => q.eq("eventId", payload.eventId))
    .first();
  if (row === null) return refuse("EVENT_NOT_FOUND");
  const state = checkEventWritebackState(row.status, payload.outcome);
  if (!state.ok) return refuse(state.code);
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
      return applyEventWriteback(ctx, command.payload);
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
    if (decision === "replay" && existing !== null) return { ok: true, outcome: existing.outcome };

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
    });
    return applied;
  },
});

export type OverdueQueryPage = {
  schemaVersion: 1;
  // The server's UTC date. n8n never supplies it.
  reminderDateUtc: string;
  items: unknown[];
  nextCursor: string | null;
};

// Contract foundation: a valid, empty page. The overdue task fills items from
// approved loans whose end date is before reminderDateUtc, paginated by cursor.
export const overdueQuery = internalQueryGeneric({
  args: overdueQueryArgs,
  handler: async (): Promise<OverdueQueryPage> => ({
    schemaVersion: 1,
    reminderDateUtc: todayUtc(Date.now()),
    items: [],
    nextCursor: null,
  }),
});
