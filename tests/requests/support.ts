import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import type { DataModelFromSchemaDefinition, DocumentByName } from "convex/server";
import { vi } from "vitest";

import schema from "../../convex/schema";

/*
 * Shared fixtures for the borrow lifecycle tests: a fixed UTC clock, one
 * synthetic admin and three ordinary users (a lender, a borrower and an
 * unrelated neighbour). No real emails, names or credentials.
 *
 * convex-test runs each transaction at max(clock, last commit + 1 ms), so a test
 * seeds its rows first and only then moves the clock to a boundary. Assertions
 * on server times therefore use a small window, not an exact value.
 */

export const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/tools.ts": () => import("../../convex/tools"),
  "../../convex/requests.ts": () => import("../../convex/requests"),
  "../../convex/loans.ts": () => import("../../convex/loans"),
};

export const ISSUER = "https://issuer.example";
export const ADMIN = "user_synthetic_admin";
export const LENDER = "user_synthetic_lender";
export const BORROWER = "user_synthetic_borrower";
export const NEIGHBOUR = "user_synthetic_neighbour";

export const NOON = Date.parse("2026-12-28T12:00:00.000Z");
export const TODAY = "2026-12-28";
// The test runtime may commit a few milliseconds after the frozen clock.
export const WINDOW_MS = 50;

export function freezeClock(): void {
  // Freeze only Date so the clock cannot move while a function runs.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
  vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", ADMIN);
}

export function restoreClock(): void {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
}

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
export type Caller = World["lender"];

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
export type ToolDoc = DocumentByName<DataModel, "tools">;
export type RequestDoc = DocumentByName<DataModel, "borrowRequests">;
export type ToolId = ToolDoc["_id"];
export type RequestId = RequestDoc["_id"];
export type RequestStatus = RequestDoc["status"];

export const DRILL = {
  name: "Cordless drill",
  category: "tools",
  condition: "good",
  description: "18V with two batteries",
} as const;

/** Creates the three ordinary users' rows, so reads and direct seeding work. */
export async function registerAll(w: World): Promise<void> {
  for (const caller of [w.lender, w.borrower, w.neighbour, w.admin]) {
    await caller.mutation(anyApi.tools.register, {});
  }
}

/** An active listing owned by `caller` (the lender unless stated). */
export async function listTool(w: World, caller: Caller = w.lender, overrides: Record<string, unknown> = {}) {
  return (await caller.mutation(anyApi.tools.create, { ...DRILL, ...overrides })) as ToolId;
}

export async function userIdOf(t: World["t"], subject: string) {
  const rows = await t.run(async (ctx) => ctx.db.query("users").collect());
  const row = rows.find((candidate) => candidate.subject === subject);
  if (row === undefined) throw new Error("synthetic user missing");
  return row._id;
}

export async function requestRow(t: World["t"], id: RequestId): Promise<RequestDoc | null> {
  return t.run(async (ctx) => ctx.db.get(id));
}

export async function allRequests(t: World["t"]) {
  return t.run(async (ctx) => ctx.db.query("borrowRequests").collect());
}

export async function outboxRows(t: World["t"]) {
  return t.run(async (ctx) => ctx.db.query("notificationOutbox").collect());
}

export async function outboxTypes(t: World["t"]): Promise<string[]> {
  return (await outboxRows(t)).map((row) => row.eventType).sort();
}

export async function toolRow(t: World["t"], id: ToolId) {
  return t.run(async (ctx) => ctx.db.get(id));
}

/** Soft-removes a listing directly, as the later admin task will. */
export async function removeToolDirectly(t: World["t"], id: ToolId) {
  await t.run(async (ctx) => ctx.db.patch(id, { status: "removed", removedAt: NOON, updatedAt: NOON }));
}

/**
 * Inserts a request row directly (the state a deployment would hold), with the
 * snapshots and owner copied from the tool. Does not write an outbox row.
 */
export async function seedRequest(
  w: World,
  toolId: ToolId,
  input: {
    status: RequestStatus;
    startDate: string;
    endDate: string;
    borrower?: string;
    toolNameAtRequest?: string;
  },
): Promise<RequestId> {
  const tool = await toolRow(w.t, toolId);
  if (tool === null) throw new Error("synthetic tool missing");
  const borrowerId = await userIdOf(w.t, input.borrower ?? BORROWER);
  return w.t.run(async (ctx) =>
    ctx.db.insert("borrowRequests", {
      toolId,
      borrowerId,
      ownerId: tool.ownerId,
      toolNameAtRequest: input.toolNameAtRequest ?? tool.name,
      categoryAtRequest: tool.category,
      startDate: input.startDate,
      endDate: input.endDate,
      status: input.status,
      createdAt: NOON,
      updatedAt: NOON,
      ...(input.status === "pending" ? {} : { decidedAt: NOON }),
      ...(input.status === "returned" ? { returnedAt: NOON } : {}),
    }),
  );
}

export async function createRequest(
  caller: Caller,
  toolId: ToolId,
  startDate: string,
  endDate: string,
): Promise<RequestId> {
  return (await caller.mutation(anyApi.requests.create, { toolId, startDate, endDate })) as RequestId;
}

/** The error data a rejected call carries, so two refusals can be compared. */
export async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: unknown }).data;
  }
  throw new Error("expected the call to be refused");
}

/** A request id that is well formed but whose row no longer exists. */
export async function missingRequestId(w: World, toolId: ToolId): Promise<RequestId> {
  const id = await seedRequest(w, toolId, { status: "pending", startDate: "2027-01-05", endDate: "2027-01-06" });
  await w.t.run(async (ctx) => ctx.db.delete(id));
  return id;
}
