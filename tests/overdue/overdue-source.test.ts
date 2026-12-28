import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Static checks on the overdue sources (REQ-031-AC2, AC3, AC5, AC6): the pure rules
 * are pure, the query is internal, read only and bounded, n8n supplies no date or
 * status, the reminder write-back keeps its uniqueness and recheck, and the wiring
 * runs the overdue tests.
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

// The source of the query function only.
const query = automation.slice(automation.indexOf("export const overdueQuery"), automation.indexOf("export type ClaimedEvent"));
// The helpers the query uses to read candidates and the cursor position.
const helpers = automation.slice(automation.indexOf("async function resolveCursor"), automation.indexOf("export const overdueQuery"));
const applyReminder = automation.slice(automation.indexOf("async function applyReminder"), automation.indexOf("const LEASE_CLEARED"));

describe("convex/domain/overdue.ts", () => {
  it("is pure: only sibling imports, no environment, clock, randomness, network or logging", () => {
    for (const match of overdue.matchAll(/from "([^"]+)"/g)) expect(match[1]).toMatch(/^\.\/[A-Za-z]+$/);
    expect(overdue).not.toMatch(/process\.env|Date\.now|new Date\b|Math\.random|crypto\b|fetch\s*\(|console\./);
    expect(overdue).not.toMatch(/from "convex/);
  });
});

describe("the overdue query in convex/automation.ts", () => {
  it("is internal, takes the page size and cursor only, and is the one query in the module", () => {
    expect(automation).toMatch(/export const overdueQuery = internalQueryGeneric\(\{\s*args: overdueQueryArgs,/);
    expect([...automation.matchAll(/internalQueryGeneric\(/g)]).toHaveLength(1);
    const validators = readCode("../../convex/lib/validators.ts");
    const args = validators.slice(validators.indexOf("export const overdueQueryArgs"), validators.indexOf("export const overdueQueryArgs") + 120);
    expect(args).toMatch(/limit: v\.number\(\),\s*cursor: v\.optional\(v\.string\(\)\),\s*\}/);
  });

  it("writes nothing", () => {
    expect(query + helpers).not.toMatch(/db\.(insert|patch|replace|delete)\(|runMutation|scheduler/);
  });

  it("derives the date from the server clock once, and reads no identity or environment", () => {
    expect([...query.matchAll(/Date\.now\(\)/g)]).toHaveLength(1);
    expect(query).toMatch(/reminderDateFor\(Date\.now\(\)\)/);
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

  it("looks a loan up in the reminders by request and today's date to leave out what was processed", () => {
    expect(query).toMatch(/withIndex\("by_request_date", \(q\) => q\.eq\("requestId", loan\._id\)\.eq\("reminderDateUtc", today\)\)/);
  });

  it("answers a bad limit or cursor as a stable code value, not a thrown error", () => {
    expect([...query.matchAll(/code: "INVALID_PAYLOAD"/g)]).toHaveLength(2);
    expect(query).not.toMatch(/\bthrow\b|ConvexError/);
  });

  it("builds items only through buildOverdueItem", () => {
    expect(query).toMatch(/buildOverdueItem\(loan, today\)/);
    expect(query).not.toMatch(/ownerId|toolId|subject|issuer|email|phone/);
  });
});

describe("the reminder write-back keeps its rules", () => {
  it("rechecks the stored request and the date before it writes", () => {
    expect(applyReminder.indexOf("checkReminderWriteback(")).toBeGreaterThan(-1);
    expect(applyReminder.indexOf("checkReminderWriteback(")).toBeLessThan(applyReminder.indexOf("db.insert("));
    expect(applyReminder).toMatch(/today: todayUtc\(now\)/);
  });

  it("refuses a second reminder for one loan and UTC day before it inserts", () => {
    expect(applyReminder).toMatch(/withIndex\("by_request_date"/);
    expect(applyReminder.indexOf("by_request_date")).toBeLessThan(applyReminder.indexOf("db.insert("));
    expect(applyReminder).toMatch(/existing !== null\) return refuse\("CALLBACK_STATE_CONFLICT"\)/);
  });

  it("stores the key the server derives, not one from the command", () => {
    expect(applyReminder).toMatch(/reminderKey: reminderKeyFor\(requestId, payload\.reminderDateUtc\)/);
  });

  it("does not add a reservation table: reminders, receipts and failures stay the only automation rows", () => {
    expect(schema).not.toMatch(/reservation/i);
    expect([...automation.matchAll(/db\.insert\(\s*"([A-Za-z]+)"/g)].map((match) => match[1]).sort()).toEqual([
      "automationFailures",
      "automationReceipts",
      "overdueReminders",
    ]);
  });
});

describe("the HTTP route", () => {
  it("passes the page size and cursor to the internal query and answers its refusal as a stable code", () => {
    const route = http.slice(http.indexOf("path: AUTOMATION_PATHS.overdueQuery"), http.indexOf("path: AUTOMATION_PATHS.remindersWriteback"));
    expect(route).toMatch(/parseOverdueQuery\(verified\.body\)/);
    expect(route).toMatch(/limit: query\.value\.limit/);
    expect(route).toMatch(/if \(!result\.ok\) return errorResponse\(result\.code\)/);
    expect(route).not.toMatch(/Date\.now|process\.env/);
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
