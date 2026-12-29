import { mutationGeneric, queryGeneric } from "convex/server";
import type {
  DataModelFromSchemaDefinition,
  DocumentByName,
  GenericMutationCtx,
  GenericQueryCtx,
} from "convex/server";

import {
  checkApproval,
  checkCreateRequest,
  checkPendingRequestLimits,
  isOverdueLoan,
  type Loan,
} from "./domain/availability";
import { LIMITS, type BorrowStatus } from "./domain/catalog";
import { todayUtc } from "./domain/dates";
import { actorFor, authorizeTransition } from "./domain/stateMachine";
import { ensureViewer, requireViewer, type Viewer } from "./lib/identity";
import { enqueueOutboxEvent } from "./lib/outbox";
import {
  createBorrowRequestArgs,
  requestTransitionArgs,
  throwDomainError,
  unwrap,
} from "./lib/validators";
import type schema from "./schema";

/*
 * Borrow requests: create, approve, decline, and the two scoped views. Returning
 * a loan is in convex/loans.ts.
 *
 * State machine: pending -> approved | declined, then approved -> returned.
 * There is no cancellation and no expiry transition. Admin powers are limited to
 * removing listings, viewing all loans and marking a lender trusted (Decision
 * 0004), so an admin has no extra right here: an admin who is not the tool owner
 * is treated like any other unrelated user.
 *
 * The caller is always the authenticated identity. No function accepts a
 * borrower, owner, status, role, trusted flag, availability, overdue flag or
 * time argument: Convex rejects unknown arguments before a handler runs, the
 * owner is copied from the tool, and every timestamp is the server clock
 * (Date.now(), read once per mutation and also given to the outbox helper).
 *
 * Every state change writes its outbox event in the same mutation with
 * enqueueOutboxEvent, which builds the event from the stored row. Nothing here
 * calls n8n, fetches, or schedules: if delivery is down the mutation still
 * succeeds and the event waits in the outbox.
 *
 * Policy per function:
 * - create: any signed-in caller (their own user row is created if missing) who
 *   is not the tool owner. The tool must be active; the dates must pass
 *   validateRequestDates; the range must not overlap an approved, unreturned
 *   loan of the tool (future ones included). Pending requests do not reserve the
 *   tool. Pending-request limits per borrower, read from the caller's own open
 *   requests in the same mutation: a second pending request for the same tool
 *   with an overlapping range is DUPLICATE_PENDING_REQUEST, and a caller who
 *   already holds LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER pending requests gets
 *   PENDING_REQUEST_LIMIT_REACHED. A pending request whose start date is before
 *   today (UTC) has expired, cannot be approved any more and counts toward neither
 *   check. Other borrowers' pending requests are never read, so different borrowers
 *   may still overlap. A missing tool gives
 *   TOOL_NOT_FOUND and a removed one TOOL_REMOVED: listings are visible to every
 *   signed-in user, so this reveals nothing private.
 * - approve: the tool owner only, pending only. Rechecked in the same mutation:
 *   tool still active (TOOL_REMOVED), start date not yet past
 *   (REQUEST_WINDOW_EXPIRED, the request stays pending), no overdue unreturned
 *   loan on the tool (OVERDUE_LOAN_BLOCKING) and no overlapping approved loan
 *   (DATE_OVERLAP). The tool's approved requests are read inside the mutation,
 *   so two concurrent approvals read and write the same index range; one of them
 *   conflicts and retries, sees the other's approval and fails with DATE_OVERLAP.
 * - decline: the tool owner only, pending only. It does not recheck the tool or
 *   the window, so an owner can always clear a request that can no longer be
 *   approved.
 * - listMine: the caller's own requests (My requests), newest first, at most
 *   LIMITS.REQUEST_LIST_LIMIT rows.
 * - listIncoming: requests on tools the caller owns (Incoming requests), newest
 *   first, at most LIMITS.REQUEST_LIST_LIMIT rows.
 * - Both views give each overdue loan lastReminderAt: when the latest reminder
 *   for it was recorded as sent (the receivedAt of the overdueReminders row with
 *   outcome "sent" and the newest reminder date), or null. Failed, skipped and
 *   reserved rows are not reminders, however many newer ones there are. Only
 *   overdue rows read reminders: each reads its own reminder rows, newest reminder
 *   date first, up to the first sent one.
 *
 * Generic refusal: a request that is missing, and a request the caller is not a
 * party to (including any admin who is not a party), both give the same
 * REQUEST_NOT_FOUND, so a caller cannot tell whether an unrelated request
 * exists. A party who is not allowed to take the step gets FORBIDDEN (the
 * borrower trying to decide) or INVALID_STATE_TRANSITION.
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type ReadCtx = Pick<GenericQueryCtx<DataModel>, "auth" | "db">;
type WriteCtx = Pick<GenericMutationCtx<DataModel>, "auth" | "db">;
type RequestDoc = DocumentByName<DataModel, "borrowRequests">;
type ToolDoc = DocumentByName<DataModel, "tools">;

// The generic function context is untyped; the schema-typed view is the same db.
function readCtx(ctx: unknown): ReadCtx {
  return ctx as ReadCtx;
}

function writeCtx(ctx: unknown): WriteCtx {
  return ctx as WriteCtx;
}

// The tool's approved, unreturned loans: the only rows that block a range.
async function approvedLoans(ctx: ReadCtx, toolId: ToolDoc["_id"]): Promise<Loan[]> {
  const approved = await ctx.db
    .query("borrowRequests")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  return approved.map((request) => ({
    id: request._id,
    startDate: request.startDate,
    endDate: request.endDate,
    status: request.status,
  }));
}

// A request the caller is a party to, or the one generic error. A missing
// request and someone else's request are deliberately indistinguishable.
async function findPartyRequest(
  ctx: WriteCtx,
  viewer: Viewer,
  requestId: RequestDoc["_id"],
): Promise<RequestDoc> {
  const request = await ctx.db.get(requestId);
  if (request === null) return throwDomainError("REQUEST_NOT_FOUND");
  const actor = actorFor(viewer.user._id, request);
  if (!actor.isOwner && !actor.isBorrower) return throwDomainError("REQUEST_NOT_FOUND");
  return request;
}

export type MyRequest = {
  id: string;
  toolName: string;
  category: string;
  startDate: string;
  endDate: string;
  status: BorrowStatus;
  overdue: boolean;
  /** Overdue loans only: when the latest reminder was recorded as sent (epoch ms), else null. */
  lastReminderAt: number | null;
};

export type IncomingRequest = MyRequest & { borrowerRef: string };

function compare(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Newest first, then by id, so the order is the same on every call.
function newestFirst(a: RequestDoc, b: RequestDoc): number {
  return compare(b.createdAt, a.createdAt) || compare(a._id, b._id);
}

// When the latest reminder recorded as sent was written back, or null. "Latest" is
// the newest reminder date (reminderDateUtc), the order of the by_request_date index,
// not the newest receivedAt. Only "sent" counts: a failed, skipped or still reserved
// row is not a reminder. The filter runs before first(), so a sent reminder behind
// any number of newer unsuccessful rows is still found. The scan stays inside this
// loan's index range, which holds at most one row per UTC reminder day, and stops at
// the first sent row.
async function lastReminderSentAt(ctx: ReadCtx, requestId: RequestDoc["_id"]): Promise<number | null> {
  const sent = await ctx.db
    .query("overdueReminders")
    .withIndex("by_request_date", (q) => q.eq("requestId", requestId))
    .order("desc")
    .filter((q) => q.eq(q.field("outcome"), "sent"))
    .first();
  return sent === null ? null : sent.receivedAt;
}

// Rows are built from named fields so nothing else (ownerId, toolId, borrowerId)
// can leak. The overdue flag comes from the server clock.
async function toMyRequest(ctx: ReadCtx, request: RequestDoc, today: string): Promise<MyRequest> {
  const overdue = isOverdueLoan(
    { id: request._id, startDate: request.startDate, endDate: request.endDate, status: request.status },
    today,
  );
  return {
    id: request._id,
    toolName: request.toolNameAtRequest,
    category: request.categoryAtRequest,
    startDate: request.startDate,
    endDate: request.endDate,
    status: request.status,
    overdue,
    lastReminderAt: overdue ? await lastReminderSentAt(ctx, request._id) : null,
  };
}

/*
 * A short, non-contact label that lets an owner tell borrowers apart. It is a
 * hash of the owner and borrower ids, so it is stable for one owner and differs
 * between owners. It is not a secret and not a guarantee of anonymity: it is a short,
 * unsalted hash, so someone who already holds the ids could recompute it and compare.
 * It carries no id, name or contact detail, and the ids are never sent to the client.
 */
function borrowerRef(ownerId: string, borrowerId: string): string {
  const text = `${ownerId}:${borrowerId}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `Neighbour ${(hash >>> 0).toString(36).toUpperCase().padStart(7, "0")}`;
}

export const create = mutationGeneric({
  args: createBorrowRequestArgs,
  handler: async (ctx, args) => {
    const c = writeCtx(ctx);
    const viewer = await ensureViewer(c);
    const tool = await c.db.get(args.toolId);
    if (tool === null) return throwDomainError("TOOL_NOT_FOUND");

    const now = Date.now();
    unwrap(
      checkCreateRequest({
        toolStatus: tool.status,
        ownerId: tool.ownerId,
        borrowerId: viewer.user._id,
        startDate: args.startDate,
        endDate: args.endDate,
        approvedLoans: await approvedLoans(c, tool._id),
        today: todayUtc(now),
      }),
    );

    // The caller's own open requests that have not expired (start date today or
    // later), at most the cap: holding that many already refuses, and a duplicate is
    // looked for in the rows read. An expired pending request can no longer be
    // approved, so it counts toward neither check; the index range leaves those out
    // before the cap is applied, so they cannot hide the live ones.
    const today = todayUtc(now);
    const pending = await c.db
      .query("borrowRequests")
      .withIndex("by_borrower_status", (q) =>
        q.eq("borrowerId", viewer.user._id).eq("status", "pending").gte("startDate", today),
      )
      .take(LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER);
    unwrap(
      checkPendingRequestLimits({
        toolId: tool._id,
        startDate: args.startDate,
        endDate: args.endDate,
        today,
        pending: pending.map((request) => ({
          toolId: request.toolId,
          startDate: request.startDate,
          endDate: request.endDate,
        })),
      }),
    );

    const requestId = await c.db.insert("borrowRequests", {
      toolId: tool._id,
      borrowerId: viewer.user._id,
      ownerId: tool.ownerId,
      toolNameAtRequest: tool.name,
      categoryAtRequest: tool.category,
      startDate: args.startDate,
      endDate: args.endDate,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
    await enqueueOutboxEvent(c, { eventType: "borrow_request.created", requestId, now });
    return requestId;
  },
});

export const approve = mutationGeneric({
  args: requestTransitionArgs,
  handler: async (ctx, args) => {
    const c = writeCtx(ctx);
    const viewer = await requireViewer(c);
    const request = await findPartyRequest(c, viewer, args.requestId);
    unwrap(
      authorizeTransition({
        from: request.status,
        to: "approved",
        actor: actorFor(viewer.user._id, request),
      }),
    );

    const now = Date.now();
    const tool = await c.db.get(request.toolId);
    unwrap(
      checkApproval({
        toolStatus: tool === null ? "removed" : tool.status,
        request: {
          id: request._id,
          status: request.status,
          startDate: request.startDate,
          endDate: request.endDate,
        },
        otherLoans: await approvedLoans(c, request.toolId),
        today: todayUtc(now),
      }),
    );

    await c.db.patch(request._id, { status: "approved", decidedAt: now, updatedAt: now });
    await enqueueOutboxEvent(c, { eventType: "borrow_request.approved", requestId: request._id, now });
    return null;
  },
});

export const decline = mutationGeneric({
  args: requestTransitionArgs,
  handler: async (ctx, args) => {
    const c = writeCtx(ctx);
    const viewer = await requireViewer(c);
    const request = await findPartyRequest(c, viewer, args.requestId);
    unwrap(
      authorizeTransition({
        from: request.status,
        to: "declined",
        actor: actorFor(viewer.user._id, request),
      }),
    );

    const now = Date.now();
    await c.db.patch(request._id, { status: "declined", decidedAt: now, updatedAt: now });
    await enqueueOutboxEvent(c, { eventType: "borrow_request.declined", requestId: request._id, now });
    return null;
  },
});

export const listMine = queryGeneric({
  args: {},
  handler: async (ctx): Promise<MyRequest[]> => {
    const c = readCtx(ctx);
    const viewer = await requireViewer(c);
    const today = todayUtc(Date.now());
    const own = await c.db
      .query("borrowRequests")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", viewer.user._id))
      .order("desc")
      .take(LIMITS.REQUEST_LIST_LIMIT);
    const rows: MyRequest[] = [];
    for (const request of own.sort(newestFirst)) rows.push(await toMyRequest(c, request, today));
    return rows;
  },
});

export const listIncoming = queryGeneric({
  args: {},
  handler: async (ctx): Promise<IncomingRequest[]> => {
    const c = readCtx(ctx);
    const viewer = await requireViewer(c);
    const today = todayUtc(Date.now());
    const received = await c.db
      .query("borrowRequests")
      .withIndex("by_owner", (q) => q.eq("ownerId", viewer.user._id))
      .order("desc")
      .take(LIMITS.REQUEST_LIST_LIMIT);
    const rows: IncomingRequest[] = [];
    for (const request of received.sort(newestFirst)) {
      rows.push({
        ...(await toMyRequest(c, request, today)),
        borrowerRef: borrowerRef(request.ownerId, request.borrowerId),
      });
    }
    return rows;
  },
});
