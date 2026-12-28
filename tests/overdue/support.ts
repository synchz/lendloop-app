import { anyApi } from "convex/server";
import { vi } from "vitest";

import {
  NOON,
  NOON_SECONDS,
  PATHS,
  SECRET,
  TODAY,
  failureBody,
  freezeClock,
  makeTest,
  postSigned,
  queryBody as contractQueryBody,
  readJson,
  reminderBody,
  restoreClock,
  seedWorld,
  type T,
  type World,
} from "../automation/support";

/*
 * Fixtures for the overdue tests. Everything is synthetic: a fixed UTC clock
 * (2026-12-28 12:00:00Z), users with made-up subjects and tool names that name no
 * person. The signing key is drawn at random for each test file.
 */

export {
  NOON,
  NOON_SECONDS,
  PATHS,
  SECRET,
  TODAY,
  failureBody,
  freezeClock,
  makeTest,
  postSigned,
  readJson,
  reminderBody,
  restoreClock,
  seedWorld,
};
export type { T, World };

/*
 * The overdue query is idempotent by event id (Decision 0017): the same event id
 * with the same body is a replay, and with another body it is refused. A test that
 * means to ask a new question therefore needs a new event id, as the workflow sends
 * one for each query. This builds the contract body with a fresh event id each time;
 * a test that means a retry passes the same body again, or names the id.
 */
let querySerial = 0;
export function queryBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  querySerial += 1;
  return contractQueryBody({ eventId: `evt_query_${querySerial}`, ...overrides });
}

export const YESTERDAY = "2026-12-27";
export const TOMORROW = "2026-12-29";

export const MIDNIGHT_END = Date.parse("2026-12-28T23:59:59.000Z");
export const MIDNIGHT_START = Date.parse("2026-12-29T00:00:00.000Z");

export type LoanSeed = {
  status: "pending" | "approved" | "declined" | "returned";
  endDate: string;
  startDate?: string;
  toolName?: string;
  returnedAt?: number;
};

/** One borrow request on the world's tool. Returns its id. */
export async function seedLoan(t: T, world: World, seed: LoanSeed) {
  return t.run(async (ctx) =>
    ctx.db.insert("borrowRequests", {
      toolId: world.toolId,
      borrowerId: world.borrowerId,
      ownerId: world.ownerId,
      toolNameAtRequest: seed.toolName ?? "Cordless drill",
      categoryAtRequest: "tools",
      startDate: seed.startDate ?? "2026-12-01",
      endDate: seed.endDate,
      status: seed.status,
      ...(seed.returnedAt === undefined ? {} : { returnedAt: seed.returnedAt }),
      createdAt: NOON,
      updatedAt: NOON,
    }),
  );
}

/** Many approved loans in one transaction, in order. Returns their ids. */
export async function seedApprovedLoans(t: T, world: World, endDates: string[]) {
  return t.run(async (ctx) => {
    const ids = [];
    for (const endDate of endDates) {
      ids.push(
        await ctx.db.insert("borrowRequests", {
          toolId: world.toolId,
          borrowerId: world.borrowerId,
          ownerId: world.ownerId,
          toolNameAtRequest: "Cordless drill",
          categoryAtRequest: "tools",
          startDate: "2026-01-01",
          endDate,
          status: "approved",
          createdAt: NOON,
          updatedAt: NOON,
        }),
      );
    }
    return ids;
  });
}

/** A reminder row as the write-back would have stored it. */
export async function seedReminder(
  t: T,
  requestId: string,
  reminderDateUtc: string,
  outcome: "sent" | "failed" | "skipped" = "sent",
) {
  return t.run(async (ctx) => {
    const id = ctx.db.normalizeId("borrowRequests", requestId);
    if (id === null) throw new Error("not a borrow request id");
    return ctx.db.insert("overdueReminders", {
      requestId: id,
      reminderDateUtc,
      reminderKey: `${requestId}:${reminderDateUtc}`,
      outcome,
      receivedAt: NOON,
      ...(outcome === "failed" ? { errorCode: "SMTP_DOWN" } : {}),
    });
  });
}

/** A reservation row, as the selection would have stored it, ending at `reservedUntil`. */
export async function seedReservation(t: T, requestId: string, reminderDateUtc: string, reservedUntil?: number) {
  return t.run(async (ctx) => {
    const id = ctx.db.normalizeId("borrowRequests", requestId);
    if (id === null) throw new Error("not a borrow request id");
    return ctx.db.insert("overdueReminders", {
      requestId: id,
      reminderDateUtc,
      reminderKey: `${requestId}:${reminderDateUtc}`,
      outcome: "reserved",
      receivedAt: NOON,
      ...(reservedUntil === undefined ? {} : { reservedUntil }),
    });
  });
}

export async function reminderRows(t: T) {
  return t.run(async (ctx) => ctx.db.query("overdueReminders").collect());
}

/** The outcome of every reminder row, in the order they were created. */
export async function reminderOutcomes(t: T) {
  return (await reminderRows(t)).map((row) => row.outcome);
}

/** The reservation length, 30 minutes, written out so a test does not depend on the constant. */
export const THIRTY_MINUTES = 30 * 60 * 1000;

export async function receiptRows(t: T) {
  return t.run(async (ctx) => ctx.db.query("automationReceipts").collect());
}

export type OverdueItemRow = {
  reminderKey: string;
  requestId: string;
  toolName: string;
  endDate: string;
  recipientUserId: string;
};

export type QueryAnswer =
  | { ok: true; page: { schemaVersion: 1; reminderDateUtc: string; items: OverdueItemRow[]; nextCursor: string | null } }
  | { ok: false; code: string };

export async function queryReceiptRows(t: T) {
  return t.run(async (ctx) => ctx.db.query("overdueQueryReceipts").collect());
}

/** A SHA-256 hex string (64 lower case hex characters) made from a number, so a test can name a body. */
export function fakeHash(n: number): string {
  return n.toString(16).padStart(64, "0");
}

export type QueryArgs = { limit: number; cursor?: string; eventId?: string; canonicalPayloadHash?: string };

let directSerial = 0;

/*
 * The internal selection, called directly (no HTTP layer). It is a mutation: it
 * reserves every loan it returns. The server time is an argument; unless a test
 * passes one, it is the fixed test clock, as the HTTP action would read it. The
 * event id and the body hash come from the HTTP layer; unless a test names them,
 * each call gets a new event id and a new hash, so it is a new query.
 */
export async function runQuery(t: T, args: QueryArgs, nowMs: number = Date.now()) {
  directSerial += 1;
  const fresh = { eventId: `evt_direct_${directSerial}`, canonicalPayloadHash: fakeHash(directSerial) };
  return (await t.mutation(anyApi.automation.reserveOverdue, { ...fresh, ...args, nowMs } as never)) as QueryAnswer;
}

/** The page of a selection that must succeed. */
export async function pageOf(t: T, args: QueryArgs, nowMs?: number) {
  const answer = await runQuery(t, args, nowMs);
  if (!answer.ok) throw new Error(`query refused: ${answer.code}`);
  return answer.page;
}

/** Follows nextCursor until it is null. Returns every page. */
export async function allPages(t: T, limit: number, maxPages = 50, nowMs?: number) {
  const pages = [];
  let cursor: string | undefined;
  for (let n = 0; n < maxPages; n += 1) {
    const page = await pageOf(t, cursor === undefined ? { limit } : { limit, cursor }, nowMs);
    pages.push(page);
    if (page.nextCursor === null) return pages;
    cursor = page.nextCursor;
  }
  throw new Error("pagination did not finish");
}

/** The request ids of every item on every page, in order. */
export function idsOf(pages: Array<{ items: OverdueItemRow[] }>): string[] {
  return pages.flatMap((page) => page.items.map((item) => item.requestId));
}

/** Moves the fixed clock. Only Date is faked. */
export function setClock(ms: number): void {
  vi.setSystemTime(ms);
}

/** Signs and sends a body at the current (fixed) clock, so the replay window holds. */
export async function postNow(t: T, path: string, body: Record<string, unknown>) {
  return postSigned(t, path, body, { timestampSeconds: Math.floor(Date.now() / 1000) });
}
