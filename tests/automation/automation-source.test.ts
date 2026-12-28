import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Static checks on the automation sources: the secret is read from one
 * environment variable in one place, nothing logs, every route is a signed POST,
 * the Convex functions behind them are internal, and no schema or argument shape
 * uses v.any() (REQ-023-AC1/AC4, REQ-024-AC3, REQ-025-AC1/AC2/AC4).
 */

function read(relative: string): string {
  return readFileSync(resolve(fileURLToPath(new URL(relative, import.meta.url))), "utf8");
}

// Code only, so explanatory headers may say what is not done.
function readCode(relative: string): string {
  return read(relative).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const http = readCode("../../convex/http.ts");
const signatures = readCode("../../convex/lib/signatures.ts");
const automation = readCode("../../convex/automation.ts");
const schema = readCode("../../convex/schema.ts");
const validators = readCode("../../convex/lib/validators.ts");
const canonical = readCode("../../convex/domain/canonicalJson.ts");
const contract = readCode("../../convex/domain/automationContract.ts");

describe("convex/http.ts", () => {
  it("registers exactly four routes, all POST, on the contract paths", () => {
    expect([...http.matchAll(/http\.route\(/g)]).toHaveLength(4);
    const routes = [...http.matchAll(/path:\s*AUTOMATION_PATHS\.(\w+),\s*method:\s*"([A-Z]+)"/g)];
    expect(routes.map((match) => `${match[2]} ${match[1]}`)).toEqual([
      "POST overdueQuery",
      "POST remindersWriteback",
      "POST eventsWriteback",
      "POST failures",
    ]);
  });

  it("has no GET, pathPrefix or catch-all route", () => {
    expect(http).not.toMatch(/method:\s*"(GET|PUT|PATCH|DELETE|OPTIONS|HEAD)"/);
    expect(http).not.toMatch(/pathPrefix/);
  });

  it("verifies every request before it does anything else, with the route's own path", () => {
    expect(http).toMatch(/verifyAutomationRequest\(/);
    expect([...http.matchAll(/signedRoute\(/g)].length).toBeGreaterThanOrEqual(2);
    expect(http).toMatch(/method:\s*"POST",\s*path,/);
    expect(http).not.toMatch(/request\.url|new URL\(/);
  });

  it("reads no environment itself, logs nothing and calls no other service", () => {
    expect(http).not.toMatch(/process\.env/);
    expect(http).not.toMatch(/console\./);
    expect(http).not.toMatch(/\bfetch\s*\(/);
    expect(http).not.toMatch(/scheduler|runAfter|runAt/);
  });

  it("answers only through the stable-code helpers", () => {
    expect(http).not.toMatch(/\.stack|\.message|String\(error\)|JSON\.stringify\(error/);
    expect([...http.matchAll(/catch\s*(\([^)]*\))?\s*\{/g)]).toHaveLength(1);
  });
});

describe("convex/lib/signatures.ts", () => {
  it("reads the secret from LENDLOOP_WEBHOOK_SECRET, once, and nothing else from the environment", () => {
    expect([...signatures.matchAll(/process\.env/g)]).toHaveLength(1);
    expect(signatures).toMatch(/process\.env\.LENDLOOP_WEBHOOK_SECRET/);
  });

  it("uses Web Crypto only: no Node built-in, no package, no Node action", () => {
    expect(signatures).toMatch(/crypto\.subtle\.digest\(\s*"SHA-256"/);
    expect(signatures).toMatch(/importKey\(\s*"raw"/);
    expect(signatures).toMatch(/name:\s*"HMAC"/);
    expect(signatures).not.toMatch(/node:|from "crypto"|require\(|"use node"/);
    expect([...signatures.matchAll(/from "([^"]+)"/g)].map((match) => match[1]).sort()).toEqual([
      "../domain/automationContract",
      "../domain/canonicalJson",
      "../domain/errors",
    ]);
  });

  it("logs nothing and holds no literal key or signature", () => {
    expect(signatures).not.toMatch(/console\./);
    expect(signatures).not.toMatch(/["'][0-9a-f]{32,}["']/);
    expect(signatures).not.toMatch(/secret\s*[:=]\s*["'][^"']+["']/i);
  });

  it("compares signatures with the constant-time helper, not ===", () => {
    expect(signatures).toMatch(/constantTimeEqual\(`\$\{SIGNATURE_PREFIX\}\$\{expected\}`,\s*signatureHeader\)/);
    // A null-presence check is allowed; comparing either value to another string/digest is not.
    expect(signatures).not.toMatch(/[!=]==\s*(?:signatureHeader|expected)\b/);
    expect(signatures).not.toMatch(/\b(?:signatureHeader|expected)\s*[!=]==\s*(?!null\b)\S/);
  });
});

describe("convex/automation.ts", () => {
  // Changed on purpose by TASK-DISPATCH: the dispatcher functions live here, so the
  // list grows, and the rules below are narrowed to what each one may do. The
  // dispatcher's own checks are in tests/dispatch/dispatch-source.test.ts.
  it("registers only internal functions", () => {
    expect(automation).not.toMatch(/(?<![A-Za-z])(mutationGeneric|queryGeneric|actionGeneric|httpActionGeneric)\s*\(/);
    expect([...automation.matchAll(/export const (\w+) = (internal\w+Generic)\(/g)].map((match) => `${match[1]}:${match[2]}`)).toEqual([
      "applyCommand:internalMutationGeneric",
      "reserveOverdue:internalMutationGeneric",
      "claimBatch:internalMutationGeneric",
      "completeDelivery:internalMutationGeneric",
      "dispatchPending:internalActionGeneric",
      "sweepOutbox:internalMutationGeneric",
    ]);
  });

  it("reads no identity and logs nothing; its one environment read and one outbound call are the dispatcher's", () => {
    expect(automation).not.toMatch(/ctx\.auth|getUserIdentity|console\./);
    expect([...automation.matchAll(/process\.env\.?\[?\s*["']?([A-Za-z0-9_]+)/g)].map((match) => match[1])).toEqual(["N8N_WEBHOOK_URL"]);
    expect([...automation.matchAll(/\bfetch\s*\(/g)]).toHaveLength(1);
    // The only scheduling is the dispatcher scheduling itself.
    expect([...automation.matchAll(/scheduler\.(\w+)\(/g)].map((match) => match[1])).toEqual(["runAfter", "runAfter"]);
  });

  it("never writes a request, a tool or a user, and never deletes or replaces a row", () => {
    expect([...automation.matchAll(/db\.insert\(\s*"([A-Za-z]+)"/g)].map((match) => match[1]).sort()).toEqual([
      "automationFailures",
      "automationReceipts",
      "overdueQueryReceipts",
      "overdueReminders",
    ]);
    expect(automation).not.toMatch(/db\.(replace|delete)\(/);
    // Rows are changed only by id, through the helpers that hold the outbox rules.
    expect([...automation.matchAll(/db\.patch\(\s*([A-Za-z.]+)/g)].map((match) => match[1])).not.toContain("requestId");
  });

  it("looks a receipt up before it applies anything", () => {
    expect(automation.indexOf("by_operation_key")).toBeGreaterThan(-1);
    expect(automation.indexOf("by_operation_key")).toBeLessThan(automation.indexOf("applyOnce(c, command, now)"));
    expect(automation).toMatch(/decideReceipt\(/);
  });
});

describe("schema, validators and domain", () => {
  it("never use v.any()", () => {
    for (const code of [schema, validators, http, automation]) expect(code).not.toMatch(/v\.any\(/);
  });

  it("the automation tables carry no body, header, secret, signature or contact field", () => {
    const tables = schema.slice(schema.indexOf("automationReceipts"));
    expect(tables).not.toMatch(/\b(body|payload|headers?|secret|signature|email|phone|address|name)\s*:/i);
  });

  it("the canonical JSON and contract modules read no environment, clock or randomness", () => {
    for (const code of [canonical, contract]) {
      expect(code).not.toMatch(/process\.env|Date\.now|new Date|Math\.random|crypto\b|console\./);
    }
  });
});

describe("repository", () => {
  it("lists the secret by name only in the environment example", () => {
    const example = read("../../.env.example");
    expect(example).toMatch(/^LENDLOOP_WEBHOOK_SECRET=$/m);
  });

  it("keeps the golden vectors free of any signing key", () => {
    const vectors = read("../integration/contracts/golden-vectors.json");
    expect(vectors).not.toMatch(/"(secret|signingKey|privateKey)"\s*:/i);
  });

  it("has the shared vectors, both runtimes' tests and the integration script wired", () => {
    const config = read("../../vitest.config.mts");
    expect(config).toContain("tests/integration/**/*.test.ts");
    expect(config).toContain("tests/automation/**/*.test.ts");
    const pkg = JSON.parse(read("../../package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["test:integration"]).toBe("vitest run tests/integration");
    expect(pkg.scripts["test:convex"]).toContain("tests/automation");
    expect(readdirSync(resolve(fileURLToPath(new URL("../integration/contracts", import.meta.url))))).toEqual(
      expect.arrayContaining(["golden-vectors.json", "canonical-json.test.ts", "shared-vector-suite.ts"]),
    );
  });
});
