import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Static checks on the outbox sources (REQ-030-AC1, foundation only): the
 * insertion helper and the event rules make no network call, schedule nothing,
 * read no clock, environment or randomness, and stay an internal helper.
 */

function readCode(relative: string): string {
  const source = readFileSync(resolve(fileURLToPath(new URL(relative, import.meta.url))), "utf8");
  // Code only, so explanatory headers may say what is not done.
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function importsOf(code: string): string[] {
  return [...code.matchAll(/(?:import|export)\s[^;]*?from\s+"([^"]+)"/g)].map((match) => match[1]);
}

const helper = readCode("../../convex/lib/outbox.ts");
const rules = readCode("../../convex/domain/events.ts");

const NETWORK_OR_SCHEDULING =
  /\bfetch\b|XMLHttpRequest|WebSocket|EventSource|sendBeacon|node:(http|https|net|dns|tls|child_process)|axios|undici|ctx\.scheduler|scheduler\b|runAfter|runAt|setTimeout|setInterval|cronJobs|httpAction|ctx\.run(Mutation|Query|Action)|ctx\.storage|n8n|webhook/i;
const AMBIENT = /process\.env|Date\.now|new Date\b|Math\.random|crypto\b|performance\.now|"use node"/;

describe("convex/lib/outbox.ts", () => {
  it("makes no network call and schedules nothing", () => {
    expect(helper).not.toMatch(NETWORK_OR_SCHEDULING);
  });

  it("reads no environment, clock or randomness", () => {
    expect(helper).not.toMatch(AMBIENT);
  });

  it("imports only types from Convex and the pure event rules and validators", () => {
    const imports = importsOf(helper).sort();
    expect(imports).toEqual(["../domain/events", "../schema", "./validators", "convex/server", "convex/values"].sort());
    for (const line of helper.split("\n").filter((text) => /from "convex\/(server|values)"/.test(text))) {
      expect(line).toMatch(/^import type /);
    }
  });

  it("registers no public or internal function", () => {
    // A registration is a bare call; member calls such as ctx.db.query(...) are database reads.
    expect(helper).not.toMatch(/(?<![.\w$])(mutation|query|action|internalMutation|internalQuery|internalAction|mutationGeneric|queryGeneric|actionGeneric)\s*\(/);
  });

  it("takes only the database from the context", () => {
    expect(helper).toMatch(/Pick<GenericMutationCtx<DataModel>,\s*"db">/);
    expect(helper).not.toMatch(/ctx\.(auth|scheduler|storage|runMutation|runQuery|runAction)/);
  });

  it("writes only to the outbox and never rewrites or removes a row", () => {
    expect([...helper.matchAll(/db\.insert\(\s*"([A-Za-z]+)"/g)].map((match) => match[1])).toEqual(["notificationOutbox"]);
    expect(helper).not.toMatch(/db\.(patch|replace|delete)\(/);
    expect([...helper.matchAll(/db\s*\.query\(\s*"([A-Za-z]+)"/g)].map((match) => match[1])).toEqual(["notificationOutbox"]);
  });

  it("starts every new row pending, with no attempts, due at the supplied time", () => {
    expect(helper).toMatch(/status:\s*"pending"/);
    expect(helper).toMatch(/attemptCount:\s*0\b/);
    expect(helper).toMatch(/nextAttemptAt:\s*now\b/);
    expect(helper).not.toMatch(/lease|providerRef|lastErrorCode/);
  });
});

describe("convex/domain/events.ts", () => {
  it("imports no framework and only sibling domain modules", () => {
    expect(importsOf(rules).sort()).toEqual(["./catalog", "./dates", "./errors", "./text"]);
  });

  it("makes no network call, schedules nothing and reads no clock, environment or randomness", () => {
    expect(rules).not.toMatch(NETWORK_OR_SCHEDULING);
    expect(rules).not.toMatch(AMBIENT);
  });

  it("has no listing removal or overdue event type", () => {
    const list = rules.match(/OUTBOX_EVENT_TYPES\s*=\s*\[([\s\S]*?)\]\s*as const/);
    expect(list).not.toBeNull();
    const types = [...(list?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    expect(types).toEqual([
      "borrow_request.created",
      "borrow_request.approved",
      "borrow_request.declined",
      "borrow_request.returned",
    ]);
  });
});
