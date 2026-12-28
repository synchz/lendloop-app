import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Static checks on the dispatcher sources (REQ-030-AC2, REQ-025-AC4, REQ-032-AC2):
 * the functions that move rows are internal, the one outbound request is signed and
 * bounded, the environment is read in one place, nothing logs, randomness is used
 * only for the lease token, and the sweep is wired.
 */

function read(relative: string): string {
  return readFileSync(resolve(fileURLToPath(new URL(relative, import.meta.url))), "utf8");
}

// Code only, so explanatory headers may say what is not done.
function readCode(relative: string): string {
  return read(relative).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const automation = readCode("../../convex/automation.ts");
const crons = readCode("../../convex/crons.ts");
const policy = readCode("../../convex/domain/dispatch.ts");
const admin = readCode("../../convex/admin.ts");
const http = readCode("../../convex/http.ts");

describe("convex/automation.ts", () => {
  it("registers only internal functions, and these six", () => {
    const registered = [...automation.matchAll(/export const (\w+) = (\w+)\(/g)].map((match) => `${match[1]}:${match[2]}`).sort();
    expect(registered).toEqual(
      [
        "applyCommand:internalMutationGeneric",
        "claimBatch:internalMutationGeneric",
        "completeDelivery:internalMutationGeneric",
        "dispatchPending:internalActionGeneric",
        "reserveOverdue:internalMutationGeneric",
        "sweepOutbox:internalMutationGeneric",
      ].sort(),
    );
    expect(automation).not.toMatch(/(?<![A-Za-z])(mutationGeneric|queryGeneric|actionGeneric|httpActionGeneric)\s*\(/);
  });

  it("never reads identity, logs, or runs under the Node runtime", () => {
    expect(automation).not.toMatch(/ctx\.auth|getUserIdentity|"use node"/);
    expect(automation).not.toMatch(/\bconsole\s*\./);
  });

  it("reads exactly one environment variable, the webhook address, and takes the secret from the signature helper", () => {
    const reads = [...automation.matchAll(/process\.env\.?\[?\s*["']?([A-Za-z0-9_]+)/g)].map((match) => match[1]);
    expect(reads).toEqual(["N8N_WEBHOOK_URL"]);
    expect(automation).toMatch(/readWebhookSecret\(\)/);
    expect(automation).not.toMatch(/LENDLOOP_WEBHOOK_SECRET/);
  });

  it("makes one outbound request, signed with the contract signer, bounded and never redirected", () => {
    expect([...automation.matchAll(/\bfetch\s*\(/g)]).toHaveLength(1);
    expect(automation).toMatch(/signAutomationRequest\(/);
    expect(automation).toMatch(/path:\s*AUTOMATION_PATHS\.n8nEvents/);
    expect(automation).toMatch(/redirect:\s*"manual"/);
    expect(automation).toMatch(/signal:\s*controller\.signal/);
    expect(automation).toMatch(/DISPATCH\.REQUEST_TIMEOUT_MS/);
    expect(automation).not.toMatch(/XMLHttpRequest|WebSocket|node:(http|https|net)|axios|undici/);
  });

  it("validates a stored payload before it signs anything", () => {
    const send = automation.slice(automation.indexOf("async function deliver"));
    expect(send.indexOf("validateEventPayload(")).toBeGreaterThan(-1);
    expect(send.indexOf("validateEventPayload(")).toBeLessThan(send.indexOf("signAutomationRequest("));
    expect(send.indexOf("signAutomationRequest(")).toBeLessThan(send.indexOf("fetch("));
  });

  it("never reads a response body, an exception message or a stack", () => {
    expect(automation).not.toMatch(/\.stack\b|\.message\b|String\(error\)|response\.(text|json|arrayBuffer|blob|formData)\(/);
  });

  it("uses randomness only for the lease token", () => {
    expect(automation).not.toMatch(/Math\.random/);
    const uses = [...automation.matchAll(/crypto\.(randomUUID|getRandomValues)/g)];
    expect(uses.length).toBeGreaterThan(0);
    const token = automation.slice(automation.indexOf("function newLeaseToken"), automation.indexOf("function newLeaseToken") + 400);
    expect(token).toMatch(/crypto\.randomUUID/);
    expect(automation.replace(token, "")).not.toMatch(/crypto\.(randomUUID|getRandomValues)/);
  });

  it("claims and completes in single mutations, with the lease fence checked first", () => {
    const completion = automation.slice(automation.indexOf("export const completeDelivery"));
    expect(completion).toMatch(/row\.status !== "delivering"/);
    expect(completion).toMatch(/row\.leaseToken !== args\.leaseToken/);
    expect(completion.indexOf("row.leaseToken !== args.leaseToken")).toBeLessThan(completion.indexOf("db.patch("));
  });

  it("bounds a claim and a lease with the domain limits, not literals", () => {
    expect(automation).toMatch(/\.take\(DISPATCH\.BATCH_MAX\)/);
    expect(automation).toMatch(/now \+ DISPATCH\.LEASE_MS/);
    expect(automation).not.toMatch(/\.collect\(\)/);
  });

  it("inserts only receipts, reminders and failures, never deletes or replaces, and does not touch requests", () => {
    expect([...automation.matchAll(/db\.insert\(\s*"([A-Za-z]+)"/g)].map((match) => match[1]).sort()).toEqual([
      "automationFailures",
      "automationReceipts",
      "overdueQueryReceipts",
      "overdueReminders",
    ]);
    expect(automation).not.toMatch(/db\.(delete|replace)\(/);
    expect(automation).not.toMatch(/db\.patch\(\s*requestId|"borrowRequests"\s*,\s*\{/);
  });

  it("does not read an owner, role, trusted flag, availability or overdue status from a command", () => {
    expect(automation).not.toMatch(/payload\.(ownerId|borrowerId|role|isAdmin|trusted|available|overdue|status)\b/);
  });
});

describe("convex/crons.ts", () => {
  it("runs one sweep every 60 seconds through the internal function", () => {
    expect([...crons.matchAll(/crons\.(interval|hourly|daily|weekly|monthly|cron)\(/g)].map((match) => match[1])).toEqual(["interval"]);
    expect(crons).toMatch(/seconds:\s*DISPATCH\.SWEEP_SECONDS/);
    expect(crons).toMatch(/"automation:sweepOutbox"/);
    expect(crons).toMatch(/export default crons/);
    expect(crons).not.toMatch(/process\.env|fetch\(|console\./);
    expect(read("../../convex/domain/dispatch.ts")).toMatch(/SWEEP_SECONDS:\s*60\b/);
  });
});

describe("convex/domain/dispatch.ts", () => {
  it("is pure: no framework, environment, clock, randomness or network", () => {
    expect([...policy.matchAll(/from "([^"]+)"/g)].map((match) => match[1])).toEqual(["./automationContract"]);
    expect(policy).not.toMatch(/process\.env|Date\.now|new Date\b|Math\.random|crypto\b|fetch\s*\(|console\./);
  });

  it("holds no literal key, signature or address", () => {
    expect(policy).not.toMatch(/["'`][0-9a-fA-F]{32,}["'`]/);
    expect(policy).not.toMatch(/https?:\/\//);
  });
});

describe("the other sources keep their boundaries", () => {
  it("convex/http.ts is unchanged in what it may do: no environment, no network, no scheduling", () => {
    expect(http).not.toMatch(/process\.env/);
    expect(http).not.toMatch(/\bfetch\s*\(/);
    expect(http).not.toMatch(/scheduler|runAfter|runAt/);
    expect([...http.matchAll(/http\.route\(/g)]).toHaveLength(4);
  });

  it("the admin listing is a public query behind the admin check and reads the outbox only", () => {
    const listing = admin.slice(admin.indexOf("export const listDeliveryFailures"));
    expect(listing).toMatch(/^export const listDeliveryFailures = queryGeneric\(/);
    expect(listing.slice(0, 400)).toMatch(/requireAdminAccess\(/);
    expect(admin).not.toMatch(/db\.insert\([^)]*notificationOutbox/);
    expect(admin).not.toMatch(/enqueueOutboxEvent/);
    expect(admin).not.toMatch(/\.collect\(\)/);
  });
});

describe("wiring", () => {
  it("runs the dispatch tests in the unit and Convex suites and the contract tests in the integration suite", () => {
    expect(read("../../vitest.config.mts")).toContain("tests/dispatch/**/*.test.ts");
    expect(read("../../vitest.config.mts")).toContain("tests/integration/**/*.test.ts");
    const pkg = JSON.parse(read("../../package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["test:convex"]).toContain("tests/dispatch");
    expect(pkg.scripts["test:integration"]).toBe("vitest run tests/integration");
  });

  it("lists the webhook address by name only in the environment example", () => {
    expect(read("../../.env.example")).toMatch(/^N8N_WEBHOOK_URL=$/m);
  });
});
