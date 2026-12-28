import { mutationGeneric, queryGeneric } from "convex/server";
import type {
  DataModelFromSchemaDefinition,
  DocumentByName,
  GenericMutationCtx,
  GenericQueryCtx,
} from "convex/server";

import type { BorrowStatus } from "./domain/catalog";
import type { FailureClass } from "./domain/automationContract";
import { FAILURE_CODES, failureClassForCode } from "./domain/dispatch";
import { isAdminWithoutProfile, requireAdminAccess, requireViewer } from "./lib/identity";
import {
  ADMIN_LIST_LIMIT,
  adminUserArgs,
  removeToolArgs,
  throwDomainError,
} from "./lib/validators";
import type schema from "./schema";

/*
 * Admin: remove any listing, view all loans, mark a lender trusted.
 *
 * These are the only admin powers (Decisions 0001 and 0004). An admin does not
 * approve or decline requests on tools they do not own and does not mark loans
 * returned, so nothing here touches a request or writes an event.
 *
 * Who is an admin: only the server allowlist (LENDLOOP_ADMIN_CLERK_IDS), checked
 * on every call by requireAdminAccess / requireViewer. No role, admin flag or
 * trusted flag is accepted from arguments or read from token claims, and no role
 * is stored. Convex rejects unknown arguments, so a forged one fails before any
 * handler runs.
 *
 * Policy per function:
 * - isAdmin: any signed-in caller with a user row. Answers whether the caller is
 *   an admin, so the UI can show the admin page. It is a convenience: every
 *   admin function below checks the role itself. A caller who is on the allowlist
 *   but has no user row yet gets { isAdmin: false, setupRequired: true } so the page
 *   can say what to do; that grants nothing and the other admin functions still
 *   refuse that caller (USER_NOT_FOUND). Any other caller without a row gets
 *   USER_NOT_FOUND as before.
 * - removeListing: admin only. Soft removal (status "removed", removedAt and
 *   updatedAt set together) of any listing, including one with pending or
 *   approved requests. It never deletes the tool, never changes, declines,
 *   returns or detaches a request, and writes no lifecycle event. A pending
 *   request on the removed listing can no longer be approved (TOOL_REMOVED, in
 *   requests.ts); an approved loan can still be returned. Removing a listing that
 *   is already removed is a stable no-op: it answers { alreadyRemoved: true } and
 *   writes nothing, so removedAt keeps its first value. A missing listing gives
 *   TOOL_NOT_FOUND.
 * - listListings / listLoans / listLenders: admin only, bounded. Each returns at
 *   most ADMIN_LIST_LIMIT rows, newest first, and says whether it was cut short.
 *   Rows hold names, categories, dates, statuses and a short non-contact
 *   reference for each person; no subject, issuer or contact data. listLoans
 *   covers every status and includes loans on removed listings.
 * - listDeliveryFailures: admin only, read only, bounded. Shows what delivery
 *   gave up on, so nothing fails silently: the notification events that were
 *   exhausted (event id, event type, attempt count, safe failure code, failure
 *   class, times and the correlation ids that workflow failure reports carried for
 *   the event) and the workflow failure reports themselves (event id, class, code,
 *   workflow, execution and correlation ids, time, and the event's type and status
 *   when the event is known). Each of the two lists reads at most ADMIN_LIST_LIMIT
 *   rows, newest first, and says whether it was cut short. Exhausted events are
 *   ordered by when they were exhausted (updatedAt, which an exhausted row never
 *   changes again); reports are ordered by when they were received. Events that
 *   wait with DELIVERY_NOT_CONFIGURED are still pending, so they are not listed
 *   here; they can be seen only in the Convex dashboard. It returns no payload,
 *   recipient, lease, provider reference or secret, and it changes nothing.
 *   Replaying an exhausted event is not an admin power (admins only remove
 *   listings, view all loans and mark lenders trusted); recovery is a follow-up
 *   that needs an owner decision.
 * - markTrusted / unmarkTrusted: admin only, for a user that exists (USER_NOT_FOUND
 *   otherwise). Sets or clears the optional trustedLender flag (absent means
 *   false). Idempotent. The flag only drives a badge in authenticated views and
 *   grants no rights. Which function is called decides the value; no flag is an
 *   argument.
 *
 * Non-admin callers get FORBIDDEN (even before they have a user row) and
 * anonymous callers UNAUTHENTICATED, from the identity helpers.
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type ReadCtx = Pick<GenericQueryCtx<DataModel>, "auth" | "db">;
type WriteCtx = Pick<GenericMutationCtx<DataModel>, "auth" | "db">;
type UserDoc = DocumentByName<DataModel, "users">;

// The generic function context is untyped; the schema-typed view is the same db.
function readCtx(ctx: unknown): ReadCtx {
  return ctx as ReadCtx;
}

function writeCtx(ctx: unknown): WriteCtx {
  return ctx as WriteCtx;
}

export type AdminList<T> = { rows: T[]; truncated: boolean };

export type AdminListing = {
  id: string;
  name: string;
  category: string;
  lenderId: string;
  lenderRef: string;
  lenderTrusted: boolean;
};

export type AdminLoan = {
  id: string;
  toolName: string;
  category: string;
  startDate: string;
  endDate: string;
  status: BorrowStatus;
  lenderRef: string;
  borrowerRef: string;
};

export type AdminLender = { id: string; ref: string; trustedLender: boolean };

// An event whose delivery was given up on. failureClass is derived from the stored
// safe code; correlationIds come from the workflow failure reports for the event.
export type AdminDeliveryFailure = {
  id: string;
  eventId: string;
  eventType: string;
  attemptCount: number;
  failureCode: string | null;
  failureClass: FailureClass;
  createdAt: number;
  exhaustedAt: number;
  correlationIds: string[];
};

export type AdminWorkflowFailure = {
  id: string;
  eventId: string;
  eventType: string | null;
  eventStatus: string | null;
  failureClass: FailureClass;
  errorCode: string;
  workflowId: string | null;
  executionId: string | null;
  correlationId: string | null;
  receivedAt: number;
};

export type AdminDeliveryFailures = {
  exhausted: AdminList<AdminDeliveryFailure>;
  workflowFailures: AdminList<AdminWorkflowFailure>;
};

// Most workflow failure reports read per event to collect correlation ids.
const CORRELATION_REPORTS_PER_EVENT = 5;

/*
 * A short label that lets an admin tell people apart without contact data. It is
 * a hash of the user id, the same everywhere in the admin views. It is not a secret
 * and not a guarantee of anonymity: it is a short, unsalted hash, so someone who
 * already holds the ids could recompute it and compare. It carries no id, subject or
 * contact detail, and the ids are never part of the label.
 */
function userRef(userId: string): string {
  const text = `user:${userId}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `Neighbour ${(hash >>> 0).toString(36).toUpperCase().padStart(7, "0")}`;
}

// A list read with one extra row, cut back to the limit, with a flag.
function bounded<T>(rows: T[]): { page: T[]; truncated: boolean } {
  return { page: rows.slice(0, ADMIN_LIST_LIMIT), truncated: rows.length > ADMIN_LIST_LIMIT };
}

async function isTrusted(ctx: ReadCtx, userId: UserDoc["_id"]): Promise<boolean> {
  const user = await ctx.db.get(userId);
  return user !== null && user.trustedLender === true;
}

export const isAdmin = queryGeneric({
  args: {},
  handler: async (ctx): Promise<{ isAdmin: boolean; setupRequired?: true }> => {
    const c = readCtx(ctx);
    // An allowlisted admin whose user row does not exist yet is told to finish setup
    // instead of getting USER_NOT_FOUND. It is still not an admin here (isAdmin is
    // false) and every admin function refuses until the row exists.
    if (await isAdminWithoutProfile(c)) return { isAdmin: false, setupRequired: true };
    const viewer = await requireViewer(c);
    return { isAdmin: viewer.role === "admin" };
  },
});

export const removeListing = mutationGeneric({
  args: removeToolArgs,
  handler: async (ctx, args): Promise<{ status: "removed"; alreadyRemoved: boolean }> => {
    const c = writeCtx(ctx);
    await requireAdminAccess(c);
    const tool = await c.db.get(args.toolId);
    if (tool === null) return throwDomainError("TOOL_NOT_FOUND");
    if (tool.status === "removed") return { status: "removed", alreadyRemoved: true };
    const now = Date.now();
    await c.db.patch(tool._id, { status: "removed", removedAt: now, updatedAt: now });
    return { status: "removed", alreadyRemoved: false };
  },
});

export const listListings = queryGeneric({
  args: {},
  handler: async (ctx): Promise<AdminList<AdminListing>> => {
    const c = readCtx(ctx);
    await requireAdminAccess(c);
    const tools = await c.db
      .query("tools")
      .withIndex("by_status", (q) => q.eq("status", "active"))
      .order("desc")
      .take(ADMIN_LIST_LIMIT + 1);
    const { page, truncated } = bounded(tools);
    const rows: AdminListing[] = [];
    for (const tool of page) {
      rows.push({
        id: tool._id,
        name: tool.name,
        category: tool.category,
        lenderId: tool.ownerId,
        lenderRef: userRef(tool.ownerId),
        lenderTrusted: await isTrusted(c, tool.ownerId),
      });
    }
    return { rows, truncated };
  },
});

export const listLoans = queryGeneric({
  args: {},
  handler: async (ctx): Promise<AdminList<AdminLoan>> => {
    const c = readCtx(ctx);
    await requireAdminAccess(c);
    const requests = await c.db
      .query("borrowRequests")
      .order("desc")
      .take(ADMIN_LIST_LIMIT + 1);
    const { page, truncated } = bounded(requests);
    // Rows are built from named fields so no tool id or user id can leak.
    const rows = page.map(
      (request): AdminLoan => ({
        id: request._id,
        toolName: request.toolNameAtRequest,
        category: request.categoryAtRequest,
        startDate: request.startDate,
        endDate: request.endDate,
        status: request.status,
        lenderRef: userRef(request.ownerId),
        borrowerRef: userRef(request.borrowerId),
      }),
    );
    return { rows, truncated };
  },
});

export const listLenders = queryGeneric({
  args: {},
  handler: async (ctx): Promise<AdminList<AdminLender>> => {
    const c = readCtx(ctx);
    await requireAdminAccess(c);
    const users = await c.db
      .query("users")
      .order("desc")
      .take(ADMIN_LIST_LIMIT + 1);
    const { page, truncated } = bounded(users);
    // Only the id, the reference and the flag: no subject or issuer.
    const rows = page.map(
      (user): AdminLender => ({
        id: user._id,
        ref: userRef(user._id),
        trustedLender: user.trustedLender === true,
      }),
    );
    return { rows, truncated };
  },
});

export const listDeliveryFailures = queryGeneric({
  args: {},
  handler: async (ctx): Promise<AdminDeliveryFailures> => {
    const c = readCtx(ctx);
    await requireAdminAccess(c);

    const exhaustedEvents = await c.db
      .query("notificationOutbox")
      // An exhausted row is terminal, so its updatedAt is the time it was exhausted.
      .withIndex("by_status_updatedAt", (q) => q.eq("status", "exhausted"))
      .order("desc")
      .take(ADMIN_LIST_LIMIT + 1);
    const exhaustedPage = bounded(exhaustedEvents);
    // Rows are built from named fields, so no payload, lease or provider data leaks.
    const exhaustedRows: AdminDeliveryFailure[] = [];
    for (const event of exhaustedPage.page) {
      const reports = await c.db
        .query("automationFailures")
        .withIndex("by_eventId", (q) => q.eq("eventId", event.eventId))
        .order("desc")
        .take(CORRELATION_REPORTS_PER_EVENT);
      const correlationIds = new Set<string>();
      for (const report of reports) {
        if (report.correlationId !== undefined) correlationIds.add(report.correlationId);
      }
      exhaustedRows.push({
        id: event._id,
        eventId: event.eventId,
        eventType: event.eventType,
        attemptCount: event.attemptCount,
        failureCode: event.lastErrorCode ?? null,
        failureClass: failureClassForCode(event.lastErrorCode ?? FAILURE_CODES.UNKNOWN),
        createdAt: event.createdAt,
        exhaustedAt: event.updatedAt,
        correlationIds: [...correlationIds],
      });
    }

    const reportRows = await c.db
      .query("automationFailures")
      .withIndex("by_receivedAt")
      .order("desc")
      .take(ADMIN_LIST_LIMIT + 1);
    const reportPage = bounded(reportRows);
    const workflowRows: AdminWorkflowFailure[] = [];
    for (const report of reportPage.page) {
      const event = await c.db
        .query("notificationOutbox")
        .withIndex("by_eventId", (q) => q.eq("eventId", report.eventId))
        .first();
      workflowRows.push({
        id: report._id,
        eventId: report.eventId,
        eventType: event === null ? null : event.eventType,
        eventStatus: event === null ? null : event.status,
        failureClass: report.failureClass,
        errorCode: report.errorCode,
        workflowId: report.workflowId ?? null,
        executionId: report.executionId ?? null,
        correlationId: report.correlationId ?? null,
        receivedAt: report.receivedAt,
      });
    }

    return {
      exhausted: { rows: exhaustedRows, truncated: exhaustedPage.truncated },
      workflowFailures: { rows: workflowRows, truncated: reportPage.truncated },
    };
  },
});

export const markTrusted = mutationGeneric({
  args: adminUserArgs,
  handler: async (ctx, args): Promise<{ trustedLender: boolean }> => {
    const c = writeCtx(ctx);
    await requireAdminAccess(c);
    const user = await c.db.get(args.userId);
    if (user === null) return throwDomainError("USER_NOT_FOUND");
    if (user.trustedLender !== true) await c.db.patch(user._id, { trustedLender: true });
    return { trustedLender: true };
  },
});

export const unmarkTrusted = mutationGeneric({
  args: adminUserArgs,
  handler: async (ctx, args): Promise<{ trustedLender: boolean }> => {
    const c = writeCtx(ctx);
    await requireAdminAccess(c);
    const user = await c.db.get(args.userId);
    if (user === null) return throwDomainError("USER_NOT_FOUND");
    if (user.trustedLender === true) await c.db.patch(user._id, { trustedLender: false });
    return { trustedLender: false };
  },
});
