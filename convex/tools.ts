import { mutationGeneric, queryGeneric } from "convex/server";
import type {
  DataModelFromSchemaDefinition,
  DocumentByName,
  GenericMutationCtx,
  GenericQueryCtx,
} from "convex/server";
import { v } from "convex/values";

import { isToolCurrentlyAvailable, type Loan } from "./domain/availability";
import type { BorrowStatus } from "./domain/catalog";
import { todayUtc } from "./domain/dates";
import { checkOwnerEdit, checkOwnerRemove } from "./domain/listing";
import { validateToolInput } from "./domain/text";
import { ensureViewer, requireViewer, type Viewer } from "./lib/identity";
import {
  categoryValidator,
  createToolArgs,
  removeToolArgs,
  throwDomainError,
  unwrap,
  updateToolArgs,
} from "./lib/validators";
import type schema from "./schema";

/*
 * Listings: create, edit, remove, discovery and "My listings".
 *
 * The owner is always the authenticated caller, read from the identity by
 * ensureViewer or requireViewer. No function accepts an owner, status, role or
 * availability argument: Convex rejects unknown arguments, so a forged one
 * fails before any handler runs.
 *
 * A listing is never deleted. Removal sets status "removed" and removedAt, and
 * request history is left untouched. Admin removal is a separate function in
 * convex/admin.ts; nothing here gives an admin extra rights.
 *
 * Policy per function:
 * - register: any signed-in caller; creates their own user row if missing.
 * - create: any signed-in caller; the new listing belongs to the caller.
 * - update / remove: the owner of an active listing with no pending or approved
 *   request. A listing that is another user's, missing or already removed gives
 *   the same TOOL_NOT_FOUND error, so a caller cannot tell which it is.
 *   Open requests give LISTING_LOCKED_BY_REQUESTS (edit) or
 *   LISTING_HAS_OPEN_REQUESTS (remove), and only the owner can see them.
 * - listActive: any signed-in caller with a user row. Active listings with
 *   computed current availability, optionally for one category. No owner data.
 * - listMine: the caller's own active listings. Removed listings are left out
 *   of this view (they stay in the database as history).
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type ReadCtx = Pick<GenericQueryCtx<DataModel>, "auth" | "db">;
type WriteCtx = Pick<GenericMutationCtx<DataModel>, "auth" | "db">;
type ToolDoc = DocumentByName<DataModel, "tools">;

// The generic function context is untyped; the schema-typed view is the same db.
function readCtx(ctx: unknown): ReadCtx {
  return ctx as ReadCtx;
}

function writeCtx(ctx: unknown): WriteCtx {
  return ctx as WriteCtx;
}

export type ToolListing = {
  id: string;
  name: string;
  category: string;
  condition: string;
  description: string;
  available: boolean;
};

export type MyListing = ToolListing & { locked: boolean };

// The owner's own active listing, or the one generic error. Another user's,
// a missing and a removed listing are deliberately indistinguishable.
async function findOwnActiveTool(
  ctx: WriteCtx,
  viewer: Viewer,
  toolId: ToolDoc["_id"],
): Promise<ToolDoc> {
  const tool = await ctx.db.get(toolId);
  if (tool === null || tool.ownerId !== viewer.user._id || tool.status !== "active") {
    return throwDomainError("TOOL_NOT_FOUND");
  }
  return tool;
}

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

async function hasPendingRequest(ctx: ReadCtx, toolId: ToolDoc["_id"]): Promise<boolean> {
  const pending = await ctx.db
    .query("borrowRequests")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "pending"))
    .take(1);
  return pending.length > 0;
}

// Statuses that lock a listing. Declined and returned requests never do.
async function openRequestStatuses(ctx: ReadCtx, toolId: ToolDoc["_id"]): Promise<BorrowStatus[]> {
  const statuses: BorrowStatus[] = [];
  if (await hasPendingRequest(ctx, toolId)) statuses.push("pending");
  if ((await approvedLoans(ctx, toolId)).length > 0) statuses.push("approved");
  return statuses;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byNameThenCategory(
  a: { name: string; category: string; id: string },
  b: { name: string; category: string; id: string },
): number {
  return compare(a.name, b.name) || compare(a.category, b.category) || compare(a.id, b.id);
}

// Rows are built from named fields so nothing else (such as ownerId) can leak.
function toListing(tool: ToolDoc, available: boolean): ToolListing {
  return {
    id: tool._id,
    name: tool.name,
    category: tool.category,
    condition: tool.condition,
    description: tool.description,
    available,
  };
}

export const register = mutationGeneric({
  args: {},
  handler: async (ctx) => {
    await ensureViewer(writeCtx(ctx));
    return null;
  },
});

export const create = mutationGeneric({
  args: createToolArgs,
  handler: async (ctx, args) => {
    const c = writeCtx(ctx);
    const viewer = await ensureViewer(c);
    const input = unwrap(
      validateToolInput({
        name: args.name,
        category: args.category,
        condition: args.condition,
        description: args.description,
      }),
    );
    const now = Date.now();
    return c.db.insert("tools", {
      ownerId: viewer.user._id,
      name: input.name,
      category: input.category,
      condition: input.condition,
      description: input.description,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const update = mutationGeneric({
  args: updateToolArgs,
  handler: async (ctx, args) => {
    const c = writeCtx(ctx);
    const viewer = await ensureViewer(c);
    const tool = await findOwnActiveTool(c, viewer, args.toolId);
    unwrap(
      checkOwnerEdit({
        toolStatus: tool.status,
        requestStatuses: await openRequestStatuses(c, tool._id),
      }),
    );
    const input = unwrap(
      validateToolInput({
        name: args.name,
        category: args.category,
        condition: args.condition,
        description: args.description,
      }),
    );
    await c.db.patch(tool._id, {
      name: input.name,
      category: input.category,
      condition: input.condition,
      description: input.description,
      updatedAt: Date.now(),
    });
    return null;
  },
});

export const remove = mutationGeneric({
  args: removeToolArgs,
  handler: async (ctx, args) => {
    const c = writeCtx(ctx);
    const viewer = await ensureViewer(c);
    const tool = await findOwnActiveTool(c, viewer, args.toolId);
    unwrap(
      checkOwnerRemove({
        toolStatus: tool.status,
        requestStatuses: await openRequestStatuses(c, tool._id),
      }),
    );
    const now = Date.now();
    await c.db.patch(tool._id, { status: "removed", removedAt: now, updatedAt: now });
    return null;
  },
});

export const listActive = queryGeneric({
  args: { category: v.optional(categoryValidator) },
  handler: async (ctx, args): Promise<ToolListing[]> => {
    const c = readCtx(ctx);
    await requireViewer(c);
    const today = todayUtc(Date.now());
    const category = args.category;
    const tools =
      category === undefined
        ? await c.db
            .query("tools")
            .withIndex("by_status", (q) => q.eq("status", "active"))
            .collect()
        : await c.db
            .query("tools")
            .withIndex("by_status_category", (q) => q.eq("status", "active").eq("category", category))
            .collect();

    const rows: ToolListing[] = [];
    for (const tool of tools) {
      const loans = await approvedLoans(c, tool._id);
      rows.push(toListing(tool, isToolCurrentlyAvailable({ toolStatus: tool.status, loans, today })));
    }
    return rows.sort(byNameThenCategory);
  },
});

export const listMine = queryGeneric({
  args: {},
  handler: async (ctx): Promise<MyListing[]> => {
    const c = readCtx(ctx);
    const viewer = await requireViewer(c);
    const today = todayUtc(Date.now());
    const owned = await c.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", viewer.user._id))
      .collect();

    const rows: MyListing[] = [];
    for (const tool of owned) {
      if (tool.status !== "active") continue;
      const loans = await approvedLoans(c, tool._id);
      const locked = loans.length > 0 || (await hasPendingRequest(c, tool._id));
      rows.push({
        ...toListing(tool, isToolCurrentlyAvailable({ toolStatus: tool.status, loans, today })),
        locked,
      });
    }
    return rows.sort(byNameThenCategory);
  },
});
