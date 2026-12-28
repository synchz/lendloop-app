import { convexTest } from "convex-test";
import { anyApi } from "convex/server";

import schema from "../../convex/schema";
import {
  ADMIN,
  BORROWER,
  ISSUER,
  LENDER,
  NEIGHBOUR,
  listTool,
  registerAll,
  seedRequest,
  userIdOf,
  type Caller,
  type RequestId,
  type ToolId,
  type World as BorrowWorld,
} from "../requests/support";

/*
 * Shared fixtures for the admin tests. They reuse the borrow fixtures (fixed UTC
 * clock, one synthetic admin, a lender, a borrower and an unrelated neighbour)
 * and add the admin and public modules to the in-memory backend. No real
 * emails, names or credentials.
 */

export {
  ADMIN,
  BORROWER,
  LENDER,
  NEIGHBOUR,
  NOON,
  TODAY,
  WINDOW_MS,
  allRequests,
  createRequest,
  failureOf,
  freezeClock,
  listTool,
  outboxRows,
  registerAll,
  requestRow,
  restoreClock,
  seedRequest,
  toolRow,
  userIdOf,
  type Caller,
  type RequestId,
  type RequestStatus,
  type ToolId,
} from "../requests/support";

export const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/tools.ts": () => import("../../convex/tools"),
  "../../convex/requests.ts": () => import("../../convex/requests"),
  "../../convex/loans.ts": () => import("../../convex/loans"),
  "../../convex/admin.ts": () => import("../../convex/admin"),
  "../../convex/publicTools.ts": () => import("../../convex/publicTools"),
};

export const UNAUTHENTICATED = { data: { code: "UNAUTHENTICATED" } };
export const FORBIDDEN = { data: { code: "FORBIDDEN" } };
export const TOOL_NOT_FOUND = { data: { code: "TOOL_NOT_FOUND" } };
export const USER_NOT_FOUND = { data: { code: "USER_NOT_FOUND" } };

export function setup() {
  const t = convexTest(schema, modules);
  return {
    t,
    anonymous: t,
    admin: t.withIdentity({ issuer: ISSUER, subject: ADMIN }),
    lender: t.withIdentity({ issuer: ISSUER, subject: LENDER }),
    borrower: t.withIdentity({ issuer: ISSUER, subject: BORROWER }),
    neighbour: t.withIdentity({ issuer: ISSUER, subject: NEIGHBOUR }),
  };
}

export type World = ReturnType<typeof setup>;

/** The borrow fixtures take their own world type; the shapes are identical. */
export function asBorrowWorld(w: World): BorrowWorld {
  return w as unknown as BorrowWorld;
}

export async function ready(): Promise<World> {
  const w = setup();
  await registerAll(asBorrowWorld(w));
  return w;
}

export async function tool(w: World, caller: Caller = w.lender, overrides: Record<string, unknown> = {}): Promise<ToolId> {
  return listTool(asBorrowWorld(w), caller, overrides);
}

export async function request(
  w: World,
  toolId: ToolId,
  input: { status: "pending" | "approved" | "declined" | "returned"; startDate: string; endDate: string },
): Promise<RequestId> {
  return seedRequest(asBorrowWorld(w), toolId, input);
}

export async function userId(w: World, subject: string) {
  return userIdOf(w.t as unknown as BorrowWorld["t"], subject);
}

/** A user id that is well formed but whose row has been deleted. */
export async function missingUserId(w: World) {
  const id = await w.t.run(async (ctx) =>
    ctx.db.insert("users", { issuer: ISSUER, subject: "user_synthetic_gone", createdAt: 1 }),
  );
  await w.t.run(async (ctx) => ctx.db.delete(id));
  return id;
}

export async function usersRows(w: World) {
  return w.t.run(async (ctx) => ctx.db.query("users").collect());
}

export async function toolsRows(w: World) {
  return w.t.run(async (ctx) => ctx.db.query("tools").collect());
}

export async function requestsRows(w: World) {
  return w.t.run(async (ctx) => ctx.db.query("borrowRequests").collect());
}

export async function outboxCount(w: World): Promise<number> {
  return (await w.t.run(async (ctx) => ctx.db.query("notificationOutbox").collect())).length;
}

export { anyApi };
