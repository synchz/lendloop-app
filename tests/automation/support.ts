import { convexTest } from "convex-test";
import { vi } from "vitest";

import { AUTOMATION_PATHS } from "../../convex/domain/automationContract";
import schema from "../../convex/schema";
import { buildSigningMessage, hmacSha256Hex, signAutomationRequest } from "../../convex/lib/signatures";

/*
 * Shared fixtures for the automation contract tests: a fixed UTC clock, a random
 * signing key drawn for each test file (no credential is stored anywhere) and
 * synthetic rows. No real emails, names or addresses.
 */

export const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/http.ts": () => import("../../convex/http"),
  "../../convex/automation.ts": () => import("../../convex/automation"),
};

export const PATHS = AUTOMATION_PATHS;

export const NOON = Date.parse("2026-12-28T12:00:00.000Z");
export const NOON_SECONDS = NOON / 1000;
export const TODAY = "2026-12-28";
// The test runtime may commit a few milliseconds after the frozen clock.
export const WINDOW_MS = 50;

export const SECRET = `${crypto.randomUUID()}${crypto.randomUUID()}`;

export function freezeClock(): void {
  // Freeze only Date so the clock cannot move while a function runs.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
  vi.stubEnv("LENDLOOP_WEBHOOK_SECRET", SECRET);
}

export function restoreClock(): void {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
}

export function makeTest() {
  return convexTest(schema, modules);
}
export type T = ReturnType<typeof makeTest>;

export type PostOptions = {
  eventId?: string;
  timestampSeconds?: number;
  secret?: string;
  headers?: Record<string, string>;
};

/** Signs `body` as n8n would and sends it to `path`. */
export async function postSigned(
  t: T,
  path: string,
  body: Record<string, unknown>,
  options: PostOptions = {},
): Promise<Response> {
  const signed = await signAutomationRequest({
    secret: options.secret ?? SECRET,
    timestampSeconds: options.timestampSeconds ?? NOON_SECONDS,
    eventId: options.eventId ?? String(body.eventId),
    method: "POST",
    path,
    body,
  });
  if (!signed.ok) throw new Error(`test request could not be signed: ${signed.code}`);
  return t.fetch(path, {
    method: "POST",
    headers: { ...signed.value.headers, ...options.headers },
    body: signed.value.body,
  });
}

/*
 * Signs arbitrary text (which may be non-canonical or not even JSON) exactly as
 * given and sends it. The headers say `eventId`, which may differ from the body.
 */
export async function postRawSigned(
  t: T,
  path: string,
  rawText: string,
  options: PostOptions & { eventId: string },
): Promise<Response> {
  const timestamp = String(options.timestampSeconds ?? NOON_SECONDS);
  const signature = await hmacSha256Hex(
    options.secret ?? SECRET,
    buildSigningMessage({ timestamp, eventId: options.eventId, method: "POST", path, canonicalBody: rawText }),
  );
  return t.fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-LendLoop-Timestamp": timestamp,
      "X-LendLoop-Event-Id": options.eventId,
      "X-LendLoop-Signature": `v1=${signature}`,
      ...options.headers,
    },
    body: rawText,
  });
}

export async function readJson(response: Response): Promise<{ status: number; body: unknown; text: string }> {
  const text = await response.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, body, text };
}

/* ---------- rows ---------- */

export async function receipts(t: T) {
  return t.run(async (ctx) => ctx.db.query("automationReceipts").collect());
}

export async function reminders(t: T) {
  return t.run(async (ctx) => ctx.db.query("overdueReminders").collect());
}

export async function failures(t: T) {
  return t.run(async (ctx) => ctx.db.query("automationFailures").collect());
}

export async function outbox(t: T) {
  return t.run(async (ctx) => ctx.db.query("notificationOutbox").collect());
}

/** Every table the signed endpoints may write to. */
export async function writtenRows(t: T) {
  return { receipts: await receipts(t), reminders: await reminders(t), failures: await failures(t), outbox: await outbox(t) };
}

/** A tool, its owner and a borrower, as plain rows. */
export async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", { issuer: "https://issuer.example", subject: "user_synthetic_lender", createdAt: NOON });
    const borrowerId = await ctx.db.insert("users", { issuer: "https://issuer.example", subject: "user_synthetic_borrower", createdAt: NOON });
    const toolId = await ctx.db.insert("tools", {
      ownerId,
      name: "Cordless drill",
      category: "tools",
      condition: "good",
      description: "",
      status: "active",
      createdAt: NOON,
      updatedAt: NOON,
    });
    return { ownerId, borrowerId, toolId };
  });
}

export type World = Awaited<ReturnType<typeof seedWorld>>;

export async function seedRequest(
  t: T,
  world: World,
  input: {
    status: "pending" | "approved" | "declined" | "returned";
    startDate: string;
    endDate: string;
    returnedAt?: number;
  },
) {
  return t.run(async (ctx) =>
    ctx.db.insert("borrowRequests", {
      toolId: world.toolId,
      borrowerId: world.borrowerId,
      ownerId: world.ownerId,
      toolNameAtRequest: "Cordless drill",
      categoryAtRequest: "tools",
      startDate: input.startDate,
      endDate: input.endDate,
      status: input.status,
      ...(input.returnedAt === undefined ? {} : { returnedAt: input.returnedAt }),
      createdAt: NOON,
      updatedAt: NOON,
    }),
  );
}

export async function seedOutbox(t: T, eventId: string, status: "pending" | "delivering" | "sent" | "exhausted") {
  return t.run(async (ctx) =>
    ctx.db.insert("notificationOutbox", {
      eventId,
      eventType: "borrow_request.created",
      entityId: "entity_1",
      dedupeKey: `borrow_request.created:${eventId}`,
      status,
      attemptCount: 0,
      nextAttemptAt: NOON,
      createdAt: NOON,
      updatedAt: NOON,
    }),
  );
}

/* ---------- request bodies ---------- */

// An override whose value is undefined removes that key from the body, so a test
// can drop a default field (JSON has no undefined, and the signer refuses it).
function withOverrides(base: Record<string, unknown>, overrides: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...base, ...overrides };
  for (const key of Object.keys(merged)) {
    if (merged[key] === undefined) delete merged[key];
  }
  return merged;
}

export function failureBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return withOverrides(
    {
      schemaVersion: 1,
      eventId: "evt_example_1",
      idempotencyKey: "fail:evt_example_1:1",
      failureClass: "transient",
      errorCode: "TIMEOUT",
    },
    overrides,
  );
}

export function reminderBody(requestId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return withOverrides(
    {
      schemaVersion: 1,
      eventId: `rem_${requestId}_20261228`,
      idempotencyKey: `reminder:${requestId}:2026-12-28`,
      requestId,
      reminderDateUtc: TODAY,
      outcome: "sent",
      providerRef: "msg-0001",
    },
    overrides,
  );
}

export function eventWritebackBody(eventId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return withOverrides(
    {
      schemaVersion: 1,
      eventId,
      idempotencyKey: `writeback:${eventId}:1`,
      outcome: "sent",
      providerRef: "ref-1",
    },
    overrides,
  );
}

export function queryBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return withOverrides({ schemaVersion: 1, eventId: "evt_query_1", limit: 50 }, overrides);
}
