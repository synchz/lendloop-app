import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * convex/domain holds pure rules. It may import only from itself, so it can be
 * tested without a database and cannot depend on Convex, Next.js or React.
 */

const domainDir = resolve(fileURLToPath(new URL("../../convex/domain", import.meta.url)));
const files = readdirSync(domainDir).filter((name) => name.endsWith(".ts"));

describe("convex/domain stays pure", () => {
  it("contains the frozen rule modules", () => {
    for (const name of [
      "availability.ts",
      "authorization.ts",
      "catalog.ts",
      "dates.ts",
      "errors.ts",
      "events.ts",
      "listing.ts",
      "stateMachine.ts",
      "text.ts",
    ]) {
      expect(files, name).toContain(name);
    }
  });

  it("imports only relative sibling modules", () => {
    for (const name of files) {
      const source = readFileSync(resolve(domainDir, name), "utf8");
      const specifiers = [...source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
      for (const specifier of specifiers) {
        expect(specifier, `${name} imports ${specifier}`).toMatch(/^\.\/[A-Za-z]+$/);
      }
    }
  });

  it("does not read the environment, the clock or randomness", () => {
    for (const name of files) {
      const source = readFileSync(resolve(domainDir, name), "utf8");
      expect(source, name).not.toMatch(/process\.env|Date\.now\(|new Date\(\)|Math\.random/);
    }
  });
});
