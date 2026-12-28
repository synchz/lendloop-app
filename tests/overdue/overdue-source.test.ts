import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Static checks on the overdue sources (REQ-031-AC2, AC3, AC5, AC6): the pure rules
 * are pure, the selection is an internal mutation that reserves the loans it returns,
 * is bounded and never reads the clock (the HTTP action passes the server time),
 * n8n supplies no date or status, the reminder write-back keeps its uniqueness and
 * recheck and turns a reservation into the outcome, and the wiring runs the overdue
 * tests.
 */

function read(relative: string): string {
  return readFileSync(resolve(fileURLToPath(new URL(relative, import.meta.url))), "utf8");
}

// Code only, so explanatory headers may say what is not done.
function readCode(relative: string): string {
  return read(relative).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const overdue = readCode("../../convex/domain/overdue.ts");
const automation = readCode("../../convex/automation.ts");
const http = readCode("../../convex/http.ts");
const schema = readCode("../../convex/schema.ts");

// The source of the selection function only.
const query = automation.slice(automation.indexOf("export const reserveOverdue"), automation.indexOf("export type ClaimedEvent"));
// The helpers the selection uses to read candidates and the cursor position.
const helpers = automation.slice(automation.indexOf("async function resolveCursor"), automation.indexOf("export const reserveOverdue"));
const applyReminder = automation.slice(automation.indexOf("async function applyReminder"), automation.indexOf("const LEASE_CLEARED"));
// The query receipt: its one insert helper and the replay, which sit before the cursor helpers.
const receiptCode = automation.slice(automation.indexOf("async function insertQueryReceipt"), automation.indexOf("async function resolveCursor"));

describe("convex/domain/overdue.ts", () => {
  it("is pure: only sibling imports, no environment, clock, randomness, network or logging", () => {
    for (const match of overdue.matchAll(/from "([^"]+)"/g)) expect(match[1]).toMatch(/^\.\/[A-Za-z]+$/);
    expect(overdue).not.toMatch(/process\.env|Date\.now|new Date\b|Math\.random|crypto\b|fetch\s*\(|console\./);
    expect(overdue).not.toMatch(/from "convex/);
  });
});

describe("the overdue selection in convex/automation.ts", () => {
  it("is an internal mutation that takes the page size, the cursor, the passed server time, and the verified event id and body hash only", () => {
    expect(automation).toMatch(/export const reserveOverdue = internalMutationGeneric\(\{\s*args: reserveOverdueArgs,/);
    // No query function is left in the module: the selection writes, so it cannot be one.
    expect(automation).not.toMatch(/internalQueryGeneric|queryGeneric/);
    const validators = readCode("../../convex/lib/validators.ts");
    const start = validators.indexOf("export const reserveOverdueArgs");
    const args = validators.slice(start, validators.indexOf("};", start) + 2);
    expect(args).toMatch(
      /limit: v\.number\(\),\s*cursor: v\.optional\(v\.string\(\)\),\s*nowMs: v\.number\(\),\s*eventId: v\.string\(\),\s*canonicalPayloadHash: v\.string\(\),\s*\};/,
    );
  });

  it("writes only reminder rows and the query receipt: one insert helper for each, one patch of a reminder row, nothing else", () => {
    expect(query + helpers).not.toMatch(/db\.(replace|delete)\(|runMutation|scheduler/);
    expect([...query.matchAll(/insertReminder\(c,/g)]).toHaveLength(1);
    expect([...query.matchAll(/insertQueryReceipt\(c,/g)]).toHaveLength(1);
    expect([...query.matchAll(/db\.patch\(/g)]).toHaveLength(1);
    expect(query).toMatch(/c\.db\.patch\(row\._id, \{ receivedAt: now, reservedUntil: reservationExpiry\(now\) \}\)/);
    expect(query + helpers).not.toMatch(/db\.insert\(/);
    expect(automation).toMatch(/async function insertReminder[\s\S]*?db\.insert\("overdueReminders", row\)/);
    expect(automation).toMatch(/async function insertQueryReceipt[\s\S]*?db\.insert\("overdueQueryReceipts", row\)/);
  });

  it("checks the receipt for the event id before it reads the cursor or any loan, and answers a replay or a reuse without writing", () => {
    expect(query).toMatch(/withIndex\("by_eventId", \(q\) => q\.eq\("eventId", args\.eventId\)\)/);
    expect(query).toMatch(/decideReceipt\(receipt, args\.canonicalPayloadHash\)/);
    expect(query).toMatch(/decision === "reused"\) return \{ ok: false, code: "IDEMPOTENCY_KEY_REUSED" \}/);
    expect(query).toMatch(/decision === "replay" && receipt !== null\) return replayOverdue\(c, receipt, args\.nowMs\)/);
    const lookup = query.indexOf("overdueQueryReceipts");
    expect(lookup).toBeGreaterThan(-1);
    expect(lookup).toBeLessThan(query.indexOf("readOverdueCursor("));
    expect(lookup).toBeLessThan(query.indexOf("readOverdueCandidates("));
    expect(lookup).toBeLessThan(query.indexOf("insertReminder(c,"));
    expect(lookup).toBeLessThan(query.indexOf("db.patch("));
  });

  it("validates the event id and the hash it was given before it uses them, as a server error", () => {
    expect(query).toMatch(/isSafeEventId\(args\.eventId\)\) return \{ ok: false, code: "INTERNAL_ERROR" \}/);
    expect(query).toMatch(/isSha256Hex\(args\.canonicalPayloadHash\)\) return \{ ok: false, code: "INTERNAL_ERROR" \}/);
    expect(query.indexOf("isSha256Hex(")).toBeLessThan(query.indexOf("overdueQueryReceipts"));
    expect(query.indexOf("isSafeEventId(")).toBeLessThan(query.indexOf("overdueQueryReceipts"));
  });

  it("stores the receipt after the page is complete, in the same call, with the page that is returned", () => {
    const store = query.indexOf("insertQueryReceipt(c,");
    expect(store).toBeGreaterThan(query.indexOf("issueOverdueCursor("));
    expect(store).toBeGreaterThan(query.indexOf("throw new Error("));
    expect(query).toMatch(
      /insertQueryReceipt\(c, \{\s*eventId: args\.eventId,\s*canonicalPayloadHash: args\.canonicalPayloadHash,\s*reminderDateUtc: today,\s*items,\s*nextCursor,\s*createdAt: now,\s*\}\)/,
    );
    expect(query).toMatch(/return \{ ok: true, page \}/);
  });

  it("answers a replay from the stored page only: it rechecks each loan, keeps the stored cursor and date, and writes nothing", () => {
    const replay = receiptCode.slice(receiptCode.indexOf("async function replayOverdue"));
    expect(replay).toMatch(/isOverdueLoan\(loan, receipt\.reminderDateUtc\)/);
    expect(replay).toMatch(/isStillReservedBy\(row, receipt\.createdAt, nowMs\)/);
    expect(replay).toMatch(/query\("overdueReminders"\)/);
    expect(replay).toMatch(/nextCursor: receipt\.nextCursor/);
    expect(replay).toMatch(/reminderDateUtc: receipt\.reminderDateUtc/);
    expect(replay).not.toMatch(/db\.(insert|patch|replace|delete)\(|insertReminder|insertQueryReceipt|Date\.now|reservationExpiry/);
  });

  it("never reads the clock: the time is the passed argument, checked, and the date comes from it", () => {
    expect(query + helpers).not.toMatch(/Date\.now|new Date\b|performance\.now/);
    expect(query).toMatch(/isValidClockValue\(args\.nowMs\)/);
    expect(query).toMatch(/const now = args\.nowMs;/);
    expect(query).toMatch(/const today = reminderDateFor\(now\);/);
    expect(query + helpers).not.toMatch(/process\.env|ctx\.auth|getUserIdentity/);
  });

  it("takes overdue status from the stored rows through the pure rule", () => {
    expect(query).toMatch(/isOverdueLoan\(loan, today\)/);
    expect(query).not.toMatch(/args\.(today|date|reminderDateUtc|status|overdue|ownerId|role)\b/);
  });

  it("reads through the status and end date index, in bounded reads", () => {
    expect([...helpers.matchAll(/withIndex\("by_status_endDate"/g)]).toHaveLength(2);
    expect([...helpers.matchAll(/\.take\(/g)]).toHaveLength(2);
    expect(helpers).toMatch(/q\.eq\("status", "approved"\)/);
    expect(query + helpers).not.toMatch(/\.collect\(\)|\.paginate\(|\.filter\(/);
  });

  it("looks a loan up in the reminders by request and the reminder date, and decides through the pure rule", () => {
    expect(query).toMatch(/withIndex\("by_request_date", \(q\) => q\.eq\("requestId", loan\._id\)\.eq\("reminderDateUtc", today\)\)/);
    expect(query).toMatch(/reservationDecision\(row, now\)/);
    expect(query).toMatch(/if \(decision === "skip"\) continue;/);
  });

  it("reserves with the outcome reserved, the server's key and an expiry from the passed time", () => {
    expect(query).toMatch(/outcome: "reserved"/);
    expect(query).toMatch(/reminderKey: item\.reminderKey/);
    expect(query).toMatch(/reservedUntil: reservationExpiry\(now\)/);
    // The reservation is made before the loan is added to the page, in the same call.
    expect(query.indexOf("insertReminder(c,")).toBeLessThan(query.indexOf("items.push(item)"));
  });

  it("answers a bad limit or cursor as a stable code value, and a bad clock as an internal error", () => {
    expect([...query.matchAll(/code: "INVALID_PAYLOAD"/g)]).toHaveLength(3);
    expect(query).toMatch(/isValidClockValue\(args\.nowMs\)\) return \{ ok: false, code: "INTERNAL_ERROR" \}/);
    expect(query).not.toMatch(/ConvexError/);
  });

  it("refuses a cursor that was issued for another reminder date, before it reads or reserves anything", () => {
    expect(query).toMatch(/readOverdueCursor\(args\.cursor\)/);
    expect(query).toMatch(/issued\.reminderDateUtc !== today/);
    expect(query.indexOf("issued.reminderDateUtc !== today")).toBeLessThan(query.indexOf("readOverdueCandidates("));
    expect(query).toMatch(/issueOverdueCursor\(candidates\[lastLooked\]\._id, today\)/);
  });

  it("throws, so the reservations roll back, if a cursor cannot be written", () => {
    expect(query).toMatch(/if \(nextCursor === null\) throw new Error\(/);
    expect([...query.matchAll(/\bthrow\b/g)]).toHaveLength(1);
  });

  it("builds items only through buildOverdueItem", () => {
    expect(query).toMatch(/buildOverdueItem\(loan, today\)/);
    expect(query).not.toMatch(/ownerId|toolId|subject|issuer|email|phone/);
  });
});

describe("the reminder write-back keeps its rules", () => {
  it("rechecks the stored request and the date before it writes", () => {
    expect(applyReminder.indexOf("checkReminderWriteback(")).toBeGreaterThan(-1);
    expect(applyReminder.indexOf("checkReminderWriteback(")).toBeLessThan(applyReminder.indexOf("db.patch("));
    expect(applyReminder.indexOf("checkReminderWriteback(")).toBeLessThan(applyReminder.indexOf("insertReminder("));
    expect(applyReminder).toMatch(/today: todayUtc\(now\)/);
  });

  it("refuses a second reminder for one loan and UTC day, once an outcome is recorded, before it writes", () => {
    expect(applyReminder).toMatch(/withIndex\("by_request_date"/);
    expect(applyReminder.indexOf("by_request_date")).toBeLessThan(applyReminder.indexOf("db.patch("));
    expect(applyReminder.indexOf("by_request_date")).toBeLessThan(applyReminder.indexOf("insertReminder("));
    expect(applyReminder).toMatch(
      /existing !== null && existing\.outcome !== "reserved"\) return refuse\("CALLBACK_STATE_CONFLICT"\)/,
    );
  });

  it("turns a reservation into the reported outcome on the same row and clears its expiry", () => {
    expect(applyReminder).toMatch(/db\.patch\(existing\._id, \{ \.\.\.reported, reservedUntil: undefined \}\)/);
    expect([...applyReminder.matchAll(/db\.patch\(/g)]).toHaveLength(1);
    expect([...applyReminder.matchAll(/insertReminder\(/g)]).toHaveLength(1);
  });

  it("stores the key the server derives, not one from the command", () => {
    expect(applyReminder).toMatch(/reminderKey: reminderKeyFor\(requestId, payload\.reminderDateUtc\)/);
  });

  it("keeps the reservation in the reminder row: no reservation table; reminders, receipts, query receipts and failures are the only automation rows", () => {
    expect(schema).not.toMatch(/reservations?\s*:\s*defineTable/i);
    expect([...automation.matchAll(/db\.insert\(\s*"([A-Za-z]+)"/g)].map((match) => match[1]).sort()).toEqual([
      "automationFailures",
      "automationReceipts",
      "overdueQueryReceipts",
      "overdueReminders",
    ]);
  });

  it("the query receipt table is keyed by event id and holds the hash, the date and the page, with no body or signature", () => {
    const table = schema.slice(schema.indexOf("overdueQueryReceipts: defineTable"), schema.indexOf("automationFailures: defineTable"));
    expect(table).toMatch(/eventId: v\.string\(\)/);
    expect(table).toMatch(/canonicalPayloadHash: v\.string\(\)/);
    expect(table).toMatch(/reminderDateUtc: v\.string\(\)/);
    expect(table).toMatch(/items: v\.array\(overdueItemValidator\)/);
    expect(table).toMatch(/nextCursor: v\.union\(v\.string\(\), v\.null\(\)\)/);
    expect(table).toMatch(/createdAt: v\.number\(\)/);
    expect(table).toMatch(/\.index\("by_eventId", \["eventId"\]\)/);
    expect(table).not.toMatch(/\b(body|payload|headers?|secret|signature|email|phone|address)\s*:/i);
  });

  it("the stored items have the five fields of an item and no more", () => {
    const validators = readCode("../../convex/lib/validators.ts");
    const start = validators.indexOf("export const overdueItemValidator");
    const item = validators.slice(start, validators.indexOf("});", start) + 3);
    expect([...item.matchAll(/(\w+): v\.string\(\)/g)].map((match) => match[1]).sort()).toEqual([
      "endDate",
      "recipientUserId",
      "reminderKey",
      "requestId",
      "toolName",
    ]);
  });

  it("allows 'reserved' in the stored outcome only, not in what n8n may report", () => {
    const validators = readCode("../../convex/lib/validators.ts");
    expect(validators).toMatch(/storedReminderOutcomeValidator = v\.union\([^;]*v\.literal\("reserved"\)/);
    const reported = validators.slice(validators.indexOf("export const reminderOutcomeValidator"), validators.indexOf("export const storedReminderOutcomeValidator"));
    expect(reported).not.toMatch(/reserved/);
    expect(schema).toMatch(/outcome: storedReminderOutcomeValidator/);
    expect(schema).toMatch(/reservedUntil: v\.optional\(v\.number\(\)\)/);
  });

  it("no admin view reads the reminder table, so a reserved row is never shown as a delivered reminder", () => {
    expect(readCode("../../convex/admin.ts")).not.toMatch(/overdueReminders/);
  });
});

describe("the HTTP route", () => {
  const route = http.slice(http.indexOf("path: AUTOMATION_PATHS.overdueQuery"), http.indexOf("path: AUTOMATION_PATHS.remindersWriteback"));

  it("passes the page size, the cursor, the server time, the verified event id and the body hash to the internal mutation and answers its refusal as a stable code", () => {
    expect(route).toMatch(/parseOverdueQuery\(verified\.body\)/);
    expect(route).toMatch(/ctx\.runMutation\(reserveOverdueRef, \{/);
    expect(route).not.toMatch(/runQuery/);
    expect(route).toMatch(/limit: query\.value\.limit/);
    expect(route).toMatch(/eventId: query\.value\.eventId/);
    expect(route).toMatch(/canonicalPayloadHash: verified\.canonicalPayloadHash/);
    expect(route).toMatch(/nowMs: Date\.now\(\)/);
    expect(route).toMatch(/if \(!result\.ok\) return errorResponse\(result\.code\)/);
    expect(route).not.toMatch(/process\.env/);
  });

  it("reads the clock once, after the signature check and the body check, and takes no time from the request", () => {
    expect([...route.matchAll(/Date\.now\(\)/g)]).toHaveLength(1);
    expect(route.indexOf("parseOverdueQuery(verified.body)")).toBeLessThan(route.indexOf("Date.now()"));
    expect(route).not.toMatch(/query\.value\.(now|nowMs|date|today|reminderDateUtc)/);
    const reference = http.slice(http.indexOf("const reserveOverdueRef"), http.indexOf("function jsonResponse"));
    expect(reference).toMatch(/makeFunctionReference<"mutation"/);
    expect(reference).toMatch(/"automation:reserveOverdue"/);
  });
});

describe("wiring", () => {
  it("runs the overdue tests in the unit and Convex suites, and the signed HTTP tests in the integration suite", () => {
    expect(read("../../vitest.config.mts")).toContain("tests/overdue/**/*.test.ts");
    expect(read("../../vitest.config.mts")).toContain("tests/integration/**/*.test.ts");
    const pkg = JSON.parse(read("../../package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["test:convex"]).toContain("tests/overdue");
    expect(pkg.scripts["test:integration"]).toBe("vitest run tests/integration");
  });
});
