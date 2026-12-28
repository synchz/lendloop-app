import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ADMIN_LIST_LIMIT, adminUserArgs, removeToolArgs } from "../../convex/lib/validators";

/*
 * Static checks on convex/admin.ts (REQ-021): the exact set of admin functions,
 * that each one authenticates and checks the admin role from the server
 * allowlist, that no argument carries a role, owner, status or flag, and that
 * nothing deletes, rewrites or decides a request.
 */

function readCode(relative: string): string {
  const source = readFileSync(resolve(fileURLToPath(new URL(relative, import.meta.url))), "utf8");
  // Code only, so explanatory headers may say what is not done.
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const admin = readCode("../../convex/admin.ts");
const identity = readCode("../../convex/lib/identity.ts");

const handlers = admin.split(/(?=export const \w+ = (?:mutation|query)Generic)/).slice(1);

describe("the admin function surface", () => {
  // Changed on purpose by TASK-DISPATCH: listDeliveryFailures is a read of what
  // delivery gave up on. It adds no power: it decides, replays and writes nothing.
  it("exports exactly the three admin powers and their supporting reads", () => {
    const names = [...admin.matchAll(/export const (\w+) = (?:mutation|query)Generic/g)].map((m) => m[1]).sort();
    expect(names).toEqual(
      [
        "isAdmin",
        "listDeliveryFailures",
        "listLenders",
        "listListings",
        "listLoans",
        "markTrusted",
        "removeListing",
        "unmarkTrusted",
      ].sort(),
    );
  });

  it("adds no function that decides, declines, approves or returns a request", () => {
    expect(admin).not.toMatch(/export const (approve|decline|markReturned|setRole|makeAdmin|grant)\w*/i);
    expect(admin).not.toMatch(/status:\s*"(approved|declined|returned|pending)"/);
  });

  it("registers only public functions through the generic builders", () => {
    expect(admin).not.toMatch(/internalMutation|internalQuery|internalAction|actionGeneric/);
  });
});

describe("every admin function authenticates and checks the role on the server", () => {
  it("each handler calls the admin check, except isAdmin which reads the caller's own role", () => {
    expect(handlers).toHaveLength(8);
    for (const handler of handlers) {
      if (/^export const isAdmin\b/.test(handler)) {
        expect(handler).toMatch(/requireViewer\(/);
        expect(handler).toMatch(/viewer\.role === "admin"/);
      } else {
        expect(handler).toMatch(/requireAdminAccess\(/);
      }
    }
  });

  it("the admin check refuses a non-admin before looking for a user row", () => {
    const body = identity.slice(identity.indexOf("export async function requireAdminAccess"));
    expect(body.indexOf("FORBIDDEN")).toBeGreaterThan(-1);
    expect(body.indexOf("FORBIDDEN")).toBeLessThan(body.indexOf("findUser("));
  });

  it("reads the role only from the allowlist helper, never from claims or arguments", () => {
    expect(admin).not.toMatch(/args\.(role|isAdmin|admin|trusted|trustedLender|ownerId|status)\b/);
    expect(admin).not.toMatch(/identity\.(role|roles|isAdmin|admin)\b|getUserIdentity|process\.env/);
    expect(identity).toMatch(/parseAdminAllowlist\(process\.env\.LENDLOOP_ADMIN_CLERK_IDS\)/);
  });
});

describe("what the admin functions may write", () => {
  it("never deletes or replaces a row, never inserts, and never writes an event", () => {
    expect(admin).not.toMatch(/db\.(delete|replace|insert)\(/);
    expect(admin).not.toMatch(/enqueueOutboxEvent/);
    // The outbox may be read (the delivery failure listing) and never written.
    const mentions = [...admin.matchAll(/notificationOutbox/g)];
    const reads = [...admin.matchAll(/db\s*\.query\(\s*"notificationOutbox"/g)];
    expect(mentions.length).toBeGreaterThan(0);
    expect(mentions).toHaveLength(reads.length);
  });

  it("patches only a listing's removal fields and a user's trusted flag", () => {
    const patches = [...admin.matchAll(/db\.patch\(([\s\S]*?)\);/g)].map((m) => m[1].replace(/\s+/g, " "));
    expect(patches).toHaveLength(3);
    expect(patches.filter((p) => /status: "removed", removedAt: now, updatedAt: now/.test(p))).toHaveLength(1);
    expect(patches.filter((p) => /trustedLender: (true|false)/.test(p))).toHaveLength(2);
  });

  it("makes no network call and schedules nothing", () => {
    expect(admin).not.toMatch(/\bfetch\b|runAfter|runAt|setTimeout|cronJobs|httpAction|ctx\.run(Mutation|Query|Action)|n8n|webhook/i);
  });
});

describe("argument shapes and bounds", () => {
  it("removing a listing takes only the tool id; trusting takes only the user id", () => {
    expect(Object.keys(removeToolArgs)).toEqual(["toolId"]);
    expect(Object.keys(adminUserArgs)).toEqual(["userId"]);
  });

  it("every list is bounded by a fixed limit, never an unbounded collect", () => {
    expect(ADMIN_LIST_LIMIT).toBeGreaterThan(0);
    expect(ADMIN_LIST_LIMIT).toBeLessThanOrEqual(500);
    expect(admin).not.toMatch(/\.collect\(\)/);
    // Three lists, plus the two lists of the delivery failure listing.
    expect([...admin.matchAll(/\.take\(ADMIN_LIST_LIMIT \+ 1\)/g)]).toHaveLength(5);
  });
});
