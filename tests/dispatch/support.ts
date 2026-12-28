import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import { expect, vi } from "vitest";

import { AUTOMATION_PATHS } from "../../convex/domain/automationContract";
import { buildEventPayload, type OutboxEventPayload } from "../../convex/domain/events";
import schema from "../../convex/schema";

/*
 * Shared fixtures for the dispatch tests: a fixed UTC clock, a random signing key
 * drawn for each test file (no credential is stored anywhere), a mock n8n that
 * replaces fetch, and synthetic outbox rows. No real emails, names or addresses.
 */

export { anyApi };
export {
  NOON,
  NOON_SECONDS,
  SECRET,
  eventWritebackBody,
  failureBody,
  postSigned,
  readJson,
  type T,
} from "../automation/support";
import { NOON, SECRET } from "../automation/support";

export const WEBHOOK_BASE = "https://n8n.example";
export const WEBHOOK_URL = `${WEBHOOK_BASE}${AUTOMATION_PATHS.n8nEvents}`;
export const ISSUER = "https://issuer.example";
export const ADMIN_SUBJECT = "user_synthetic_admin";
export const MEMBER_SUBJECT = "user_synthetic_member";

export const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/http.ts": () => import("../../convex/http"),
  "../../convex/automation.ts": () => import("../../convex/automation"),
  "../../convex/admin.ts": () => import("../../convex/admin"),
};

export function makeTest() {
  return convexTest(schema, modules);
}

/** Freezes only Date (so the clock cannot move while a function runs) and sets the environment. */
export function freezeClock(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
  vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("N8N_WEBHOOK_URL", WEBHOOK_BASE);
  vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", ADMIN_SUBJECT);
}

export function restoreClock(): void {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

export function setNow(ms: number): void {
  vi.setSystemTime(ms);
}

/*
 * convex-test runs each transaction at max(clock, last commit + 1 ms), so a mutation
 * that commits after an earlier commit in the same test sees the frozen clock plus
 * 1 ms. A stored time derived from "now" is therefore expected in [expected, expected + 1].
 */
export const TICK_MS = 1;

export function expectWithinTick(actual: number | undefined, expected: number): void {
  expect(actual).toBeTypeOf("number");
  expect(actual as number).toBeGreaterThanOrEqual(expected);
  expect(actual as number).toBeLessThanOrEqual(expected + TICK_MS);
}

/* ---------- mock n8n ---------- */

export type MockCall = {
  url: string;
  method: string;
  // Header names are lower case.
  headers: Record<string, string>;
  body: string;
  redirect: RequestRedirect | undefined;
  hasSignal: boolean;
};

export type MockHandler = (call: MockCall, callNumber: number) => Response | Promise<Response>;

/** Replaces the global fetch with a recorder. Returns every request the dispatcher made. */
export function installMockN8n(handler: MockHandler): MockCall[] {
  const calls: MockCall[] = [];
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call: MockCall = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? init.body : "",
      redirect: init?.redirect,
      hasSignal: init?.signal instanceof AbortSignal,
    };
    calls.push(call);
    return handler(call, calls.length);
  });
  vi.stubGlobal("fetch", mock);
  return calls;
}

export const respond = (status: number, headers: Record<string, string> = {}) => () =>
  new Response(null, { status, headers });

/** An error shaped like the one fetch raises when the request is aborted by a timeout. */
export function timeoutError(): Error {
  const error = new Error("The operation timed out");
  error.name = "TimeoutError";
  return error;
}

/* ---------- outbox rows ---------- */

export type OutboxSeed = {
  n?: number;
  status?: "pending" | "delivering" | "sent" | "exhausted";
  attemptCount?: number;
  nextAttemptAt?: number;
  // When the row last changed; for an exhausted row, when it was exhausted.
  updatedAt?: number;
  leaseToken?: string;
  leaseExpiresAt?: number;
  lastErrorCode?: string;
  providerRef?: string;
  // Replaces the stored payload; undefined removes it.
  payload?: unknown;
  withoutPayload?: boolean;
};

/** A valid stored event payload for request number `n`. */
export function eventPayload(n: number): OutboxEventPayload {
  const built = buildEventPayload({
    eventType: "borrow_request.created",
    occurredAt: NOON,
    request: {
      id: `req${n}`,
      toolName: "Cordless drill",
      category: "tools",
      startDate: "2027-01-05",
      endDate: "2027-01-07",
      status: "pending",
    },
    parties: { ownerId: "owner1", borrowerId: "borrower1" },
  });
  if (!built.ok) throw new Error(`test payload could not be built: ${built.code}`);
  return built.value;
}

export function eventIdOf(n: number): string {
  return eventPayload(n).eventId;
}

export async function seedEvent(t: ReturnType<typeof makeTest>, seed: OutboxSeed = {}) {
  const n = seed.n ?? 1;
  const payload = eventPayload(n);
  const status = seed.status ?? "pending";
  const doc = {
    eventId: payload.eventId,
    eventType: payload.eventType,
    entityId: payload.request.id,
    dedupeKey: payload.idempotencyKey,
    ...(seed.withoutPayload === true ? {} : { payload: seed.payload === undefined ? payload : seed.payload }),
    status,
    attemptCount: seed.attemptCount ?? (status === "pending" ? 0 : 1),
    nextAttemptAt: seed.nextAttemptAt ?? NOON,
    ...(seed.leaseToken === undefined ? {} : { leaseOwner: "outbox-dispatcher", leaseToken: seed.leaseToken }),
    ...(seed.leaseExpiresAt === undefined ? {} : { leaseExpiresAt: seed.leaseExpiresAt }),
    ...(seed.lastErrorCode === undefined ? {} : { lastErrorCode: seed.lastErrorCode }),
    ...(seed.providerRef === undefined ? {} : { providerRef: seed.providerRef }),
    createdAt: NOON,
    updatedAt: seed.updatedAt ?? NOON,
  };
  return t.run(async (ctx) => ctx.db.insert("notificationOutbox", doc as never));
}

export async function outboxRows(t: ReturnType<typeof makeTest>) {
  return t.run(async (ctx) => ctx.db.query("notificationOutbox").collect());
}

export async function outboxRow(t: ReturnType<typeof makeTest>, n = 1) {
  const eventId = eventIdOf(n);
  const rows = await outboxRows(t);
  const row = rows.find((candidate) => candidate.eventId === eventId);
  if (row === undefined) throw new Error(`no outbox row for event ${n}`);
  return row;
}

export async function receiptRows(t: ReturnType<typeof makeTest>) {
  return t.run(async (ctx) => ctx.db.query("automationReceipts").collect());
}

export async function failureRows(t: ReturnType<typeof makeTest>) {
  return t.run(async (ctx) => ctx.db.query("automationFailures").collect());
}

/* ---------- internal functions ---------- */

export async function claim(t: ReturnType<typeof makeTest>) {
  return t.mutation(anyApi.automation.claimBatch, {}) as Promise<{
    events: Array<{
      outboxId: string;
      eventId: string;
      eventType: string;
      payload?: unknown;
      leaseToken: string;
      attemptCount: number;
    }>;
    moreDue: boolean;
  }>;
}

export async function dispatch(t: ReturnType<typeof makeTest>) {
  return t.action(anyApi.automation.dispatchPending, {}) as Promise<{
    claimed: number;
    sent: number;
    retried: number;
    exhausted: number;
    released: number;
    ignored: number;
  }>;
}

export async function complete(
  t: ReturnType<typeof makeTest>,
  outboxId: string,
  leaseToken: string,
  result: Record<string, unknown>,
) {
  return t.mutation(anyApi.automation.completeDelivery, { outboxId, leaseToken, result } as never) as Promise<string>;
}
