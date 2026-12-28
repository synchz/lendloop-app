import { queryGeneric } from "convex/server";
import type { DataModelFromSchemaDefinition, GenericQueryCtx } from "convex/server";

import { isToolCurrentlyAvailable, type Loan } from "./domain/availability";
import { todayUtc } from "./domain/dates";
import type schema from "./schema";

/*
 * Public tool list.
 *
 * Policy: anyone may call it, signed in or not. It takes no arguments, so the
 * client cannot supply a date, owner or status. It returns an array of objects
 * with exactly two keys, `name` and `category`: no ids, no creation time, no
 * owner, description, condition or status.
 *
 * A tool is listed only when it is available right now: active, no approved
 * loan covers today (UTC, inclusive) and no approved unreturned loan is
 * overdue. Today comes from the server clock. This is not a promise for a
 * future requested period.
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;

export type PublicTool = { name: string; category: string };

export async function listPublicTools(
  ctx: Pick<GenericQueryCtx<DataModel>, "db">,
  nowMs: number,
): Promise<PublicTool[]> {
  const today = todayUtc(nowMs);
  const tools = await ctx.db
    .query("tools")
    .withIndex("by_status", (q) => q.eq("status", "active"))
    .collect();

  const rows: PublicTool[] = [];
  for (const tool of tools) {
    const approved = await ctx.db
      .query("borrowRequests")
      .withIndex("by_tool_status", (q) => q.eq("toolId", tool._id).eq("status", "approved"))
      .collect();
    const loans: Loan[] = approved.map((request) => ({
      id: request._id,
      startDate: request.startDate,
      endDate: request.endDate,
      status: request.status,
    }));
    if (isToolCurrentlyAvailable({ toolStatus: tool.status, loans, today })) {
      // Build the object from named fields so nothing else can leak through.
      rows.push({ name: tool.name, category: tool.category });
    }
  }

  return rows.sort(
    (a, b) => compare(a.name, b.name) || compare(a.category, b.category),
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const list = queryGeneric({
  args: {},
  // The generic context is untyped; the schema-typed view of it is the same db.
  handler: async (ctx) =>
    listPublicTools(ctx as unknown as Pick<GenericQueryCtx<DataModel>, "db">, Date.now()),
});
