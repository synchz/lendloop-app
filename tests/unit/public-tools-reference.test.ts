import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { anyApi, getFunctionName } from "convex/server";
import { describe, expect, it } from "vitest";

/*
 * REQ-002-AC1: the public page must call the query the server exports.
 * The client reference is not exported, so its name string is checked in the
 * source and compared with the name derived from the API path.
 */

const root = resolve(__dirname, "../..");

describe("public tools client function reference", () => {
  it("the API path resolves to publicTools:list", () => {
    expect(getFunctionName(anyApi.publicTools.list)).toBe("publicTools:list");
  });

  it("the client reference uses exactly that name", () => {
    const source = readFileSync(resolve(root, "features/tools/public/public-tools.tsx"), "utf8");
    const match = /makeFunctionReference<[\s\S]*?>\(\s*"([^"]+)"/.exec(source);
    expect(match?.[1]).toBe(getFunctionName(anyApi.publicTools.list));
  });
});
