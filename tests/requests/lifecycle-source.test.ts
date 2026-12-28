import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createBorrowRequestArgs, requestTransitionArgs } from "../../convex/lib/validators";

/*
 * Static checks on the lifecycle sources (REQ-013-AC6, REQ-014-AC5, REQ-020,
 * REQ-022-AC3): no network call or scheduling, so notification delivery cannot
 * affect a user-facing mutation; every state change records its event in the
 * same function; every function authenticates; and no argument carries an owner,
 * borrower, status, role or time.
 */

function readCode(relative: string): string {
  const source = readFileSync(resolve(fileURLToPath(new URL(relative, import.meta.url))), "utf8");
  // Code only, so explanatory headers may say what is not done.
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const requests = readCode("../../convex/requests.ts");
const loans = readCode("../../convex/loans.ts");

const NETWORK_OR_SCHEDULING =
  /\bfetch\b|XMLHttpRequest|WebSocket|sendBeacon|node:(http|https|net|dns|tls)|axios|undici|scheduler|runAfter|runAt|setTimeout|setInterval|cronJobs|httpAction|ctx\.run(Mutation|Query|Action)|n8n|webhook|process\.env|"use node"/i;

describe.each([
  ["convex/requests.ts", requests],
  ["convex/loans.ts", loans],
])("%s", (_name, code) => {
  it("makes no network call, schedules nothing and reads no environment", () => {
    expect(code).not.toMatch(NETWORK_OR_SCHEDULING);
  });

  it("takes the time from the server clock, once per function, and no randomness", () => {
    expect(code).not.toMatch(/Math\.random|crypto\./);
    expect(code).not.toMatch(/new Date\(/);
  });

  it("registers only public functions through the generic builders, no internal ones", () => {
    expect(code).not.toMatch(/internalMutation|internalQuery|internalAction|actionGeneric/);
  });
});

describe("every state change records its event in the same function", () => {
  it("convex/requests.ts: three writes, three events of the matching type", () => {
    expect([...requests.matchAll(/db\.insert\(\s*"([A-Za-z]+)"/g)].map((m) => m[1])).toEqual(["borrowRequests"]);
    expect([...requests.matchAll(/db\.patch\(/g)]).toHaveLength(2);
    expect([...requests.matchAll(/eventType:\s*"([a-z_.]+)"/g)].map((m) => m[1])).toEqual([
      "borrow_request.created",
      "borrow_request.approved",
      "borrow_request.declined",
    ]);
    expect([...requests.matchAll(/enqueueOutboxEvent\(/g)]).toHaveLength(3);
  });

  it("convex/loans.ts: one write, one returned event", () => {
    expect([...loans.matchAll(/db\.(insert|patch|replace|delete)\(/g)]).toHaveLength(1);
    expect([...loans.matchAll(/eventType:\s*"([a-z_.]+)"/g)].map((m) => m[1])).toEqual(["borrow_request.returned"]);
    expect([...loans.matchAll(/enqueueOutboxEvent\(/g)]).toHaveLength(1);
  });

  it("never touches the outbox table directly, only through the helper", () => {
    for (const code of [requests, loans]) expect(code).not.toMatch(/notificationOutbox/);
  });

  it("never deletes or replaces a request: history is kept", () => {
    for (const code of [requests, loans]) expect(code).not.toMatch(/db\.(delete|replace)\(/);
  });
});

describe("every function authenticates the caller from the session", () => {
  it("each registered function calls requireViewer or ensureViewer", () => {
    for (const code of [requests, loans]) {
      const handlers = code.split(/(?=export const \w+ = (?:mutation|query)Generic)/).slice(1);
      expect(handlers.length).toBeGreaterThan(0);
      for (const handler of handlers) expect(handler).toMatch(/(requireViewer|ensureViewer)\(/);
    }
  });

  it("takes the caller from the identity and never from an argument", () => {
    for (const code of [requests, loans]) {
      expect(code).not.toMatch(/args\.(ownerId|borrowerId|userId|role|status|returnedAt|decidedAt|now|today)\b/);
    }
  });
});

describe("argument shapes carry no owner, borrower, status, role or time", () => {
  it("creating a request takes only the tool and the two dates", () => {
    expect(Object.keys(createBorrowRequestArgs).sort()).toEqual(["endDate", "startDate", "toolId"]);
  });

  it("approve, decline and return take only the request id", () => {
    expect(Object.keys(requestTransitionArgs)).toEqual(["requestId"]);
  });
});

describe("the transition rules come from the domain modules", () => {
  it("uses the shared availability and state machine rules and the server clock helper", () => {
    expect(requests).toMatch(/checkCreateRequest\(/);
    expect(requests).toMatch(/checkApproval\(/);
    expect(requests).toMatch(/authorizeTransition\(/);
    expect(requests).toMatch(/todayUtc\(/);
    expect(loans).toMatch(/authorizeTransition\(/);
  });
});
