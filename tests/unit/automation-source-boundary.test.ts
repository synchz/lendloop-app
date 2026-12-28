import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Static checks on the automation contract sources (REQ-023-AC1/AC4,
 * REQ-025-AC1/AC4): the pure rules are pure, the signer reads only the one
 * environment variable it is meant to read and logs nothing, the HTTP layer
 * exposes exactly four POST routes, and the internal functions stay internal.
 */

function readCode(relative: string): string {
  const source = readFileSync(resolve(fileURLToPath(new URL(relative, import.meta.url))), "utf8");
  // Code only, so explanatory headers may say what is not done.
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function importsOf(code: string): string[] {
  return [...code.matchAll(/(?:import|export)\s[^;]*?from\s+"([^"]+)"/g)].map((match) => match[1]);
}

const canonical = readCode("../../convex/domain/canonicalJson.ts");
const contract = readCode("../../convex/domain/automationContract.ts");
const signatures = readCode("../../convex/lib/signatures.ts");
const http = readCode("../../convex/http.ts");
const automation = readCode("../../convex/automation.ts");

const AMBIENT = /process\.env|Date\.now|new Date\b|Math\.random|crypto\b|performance\.now|"use node"/;
const LOGGING = /\bconsole\s*\./;
const NETWORK = /\bfetch\s*\(|XMLHttpRequest|WebSocket|node:(http|https|net|dns|tls|child_process)|axios|undici/;

describe("the pure rules stay pure", () => {
  it.each([
    ["canonicalJson.ts", canonical],
    ["automationContract.ts", contract],
  ])("%s reads no environment, clock or randomness and does not log", (_name, code) => {
    expect(code).not.toMatch(AMBIENT);
    expect(code).not.toMatch(LOGGING);
    expect(code).not.toMatch(NETWORK);
  });

  it("canonicalJson.ts imports only the error helpers", () => {
    expect(importsOf(canonical)).toEqual(["./errors"]);
  });

  it("automationContract.ts imports only other domain modules", () => {
    for (const path of importsOf(contract)) expect(path, path).toMatch(/^\.\//);
  });
});

describe("convex/lib/signatures.ts", () => {
  it("reads exactly one environment variable, LENDLOOP_WEBHOOK_SECRET", () => {
    const reads = [...signatures.matchAll(/process\.env\.?\[?\s*["']?([A-Za-z0-9_]+)/g)].map((match) => match[1]);
    expect(reads).toEqual(["LENDLOOP_WEBHOOK_SECRET"]);
  });

  it("uses Web Crypto only, and does not log, call out or use a random source", () => {
    expect(signatures).toMatch(/crypto\.subtle/);
    expect(signatures).not.toMatch(/node:crypto|require\(|createHmac|createHash/);
    expect(signatures).not.toMatch(LOGGING);
    expect(signatures).not.toMatch(NETWORK);
    expect(signatures).not.toMatch(/Math\.random|Date\.now|new Date\b/);
  });

  it("compares signatures with the constant-time helper, not with ===", () => {
    expect(signatures).toMatch(/constantTimeEqual\(/);
    // Comparing with null (a missing header) is fine; comparing the value is not.
    expect(signatures).not.toMatch(/signatureHeader\s*(===|!==)(?!\s*null\b)|(===|!==)\s*signatureHeader/);
  });

  it("holds no long hex or base64 literal that could be a key", () => {
    expect(signatures).not.toMatch(/["'`][0-9a-fA-F]{32,}["'`]/);
    expect(signatures).not.toMatch(/["'`][A-Za-z0-9+/]{40,}={0,2}["'`]/);
  });
});

describe("convex/http.ts", () => {
  it("registers exactly four routes, all POST, and no other method", () => {
    expect([...http.matchAll(/http\.route\(/g)]).toHaveLength(4);
    const methods = [...http.matchAll(/http\.route\(\{[^}]*?method:\s*"([A-Z]+)"/g)].map((match) => match[1]);
    expect(methods).toEqual(["POST", "POST", "POST", "POST"]);
  });

  it("every handler goes through the signature check", () => {
    expect([...http.matchAll(/httpActionGeneric\(/g)]).toHaveLength(1);
    expect(http).toMatch(/verifyAutomationRequest\(/);
    expect([...http.matchAll(/handler:\s*(signedRoute|writeRoute)\(/g)]).toHaveLength(4);
  });

  it("reads the secret only through readWebhookSecret and the clock only on the server", () => {
    expect(http).not.toMatch(/process\.env/);
    expect(http).toMatch(/readWebhookSecret\(\)/);
  });

  it("does not log and does not put the error object, a header or the body in a response", () => {
    expect(http).not.toMatch(LOGGING);
    expect(http).not.toMatch(/\.stack\b|error\.message|e\.message|String\(error\)|request\.headers\.get/);
    expect(http).toMatch(/catch\s*\{\s*return errorResponse\("INTERNAL_ERROR"\)/);
  });

  it("calls only the internal automation functions", () => {
    const references = [...http.matchAll(/makeFunctionReference<[\s\S]*?>\(\s*"([^"]+)"/g)].map((match) => match[1]).sort();
    expect(references).toEqual(["automation:applyCommand", "automation:reserveOverdue"]);
  });
});

// Changed on purpose by TASK-DISPATCH: the dispatcher is part of this module, so it
// now defines six internal functions, reads the webhook address, makes the one
// outbound request and schedules itself. The rules are narrowed, not dropped; the
// dispatcher's own checks are in tests/dispatch/dispatch-source.test.ts.
describe("convex/automation.ts", () => {
  it("defines internal functions only", () => {
    expect([...automation.matchAll(/export const (\w+) = (\w+)\(/g)].map((match) => [match[1], match[2]])).toEqual([
      ["applyCommand", "internalMutationGeneric"],
      ["reserveOverdue", "internalMutationGeneric"],
      ["claimBatch", "internalMutationGeneric"],
      ["completeDelivery", "internalMutationGeneric"],
      ["dispatchPending", "internalActionGeneric"],
      ["sweepOutbox", "internalMutationGeneric"],
    ]);
    expect(automation).not.toMatch(/\b(mutationGeneric|queryGeneric|actionGeneric|httpActionGeneric)\(/);
  });

  it("reads one environment variable, never logs and makes one outbound request", () => {
    expect(automation).not.toMatch(/"use node"/);
    expect(automation).not.toMatch(LOGGING);
    expect([...automation.matchAll(/process\.env\.?\[?\s*["']?([A-Za-z0-9_]+)/g)].map((match) => match[1])).toEqual(["N8N_WEBHOOK_URL"]);
    expect([...automation.matchAll(/\bfetch\s*\(/g)]).toHaveLength(1);
    expect(automation).not.toMatch(/XMLHttpRequest|WebSocket|node:(http|https|net|dns|tls|child_process)|axios|undici/);
    expect(automation).not.toMatch(/runAt|ctx\.runAction/);
  });

  it("never reads an owner, role, trusted flag, availability or overdue status from the command", () => {
    expect(automation).not.toMatch(/payload\.(ownerId|borrowerId|role|isAdmin|trusted|available|overdue|status)\b/);
  });
});
