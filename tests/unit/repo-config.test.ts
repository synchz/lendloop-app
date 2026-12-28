import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../..", import.meta.url));

function read(relativePath: string): string {
  return readFileSync(resolve(root, relativePath), "utf8");
}

describe("package.json", () => {
  const pkg = JSON.parse(read("package.json")) as {
    private?: boolean;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  it("is private", () => {
    expect(pkg.private).toBe(true);
  });

  it("pins every dependency to an exact version", () => {
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(Object.keys(all).length).toBeGreaterThan(0);
    for (const [name, version] of Object.entries(all)) {
      expect(version, `${name} must be pinned`).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it("defines the required scripts", () => {
    expect(pkg.scripts).toMatchObject({
      dev: "next dev",
      lint: "eslint .",
      typecheck: "tsc --noEmit",
      "test:unit": "vitest run",
      build: "next build",
    });
  });
});

describe(".env.example", () => {
  const lines = read(".env.example").split("\n");
  const assignments = lines.filter(
    (line) => line.trim() !== "" && !line.trim().startsWith("#"),
  );

  it("lists the expected variable names", () => {
    const names = assignments.map((line) => line.split("=")[0]);
    expect(names).toEqual(
      expect.arrayContaining([
        "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
        "CLERK_SECRET_KEY",
        "CLERK_JWT_ISSUER_DOMAIN",
        "NEXT_PUBLIC_CLERK_SIGN_IN_URL",
        "NEXT_PUBLIC_CONVEX_URL",
        "LENDLOOP_ADMIN_CLERK_IDS",
        "N8N_WEBHOOK_URL",
        "LENDLOOP_WEBHOOK_SECRET",
        "LENDLOOP_CONVEX_SITE_URL",
      ]),
    );
  });

  it("contains names only, never values", () => {
    expect(assignments.length).toBeGreaterThan(0);
    for (const line of assignments) {
      expect(line, "must be NAME= with no value").toMatch(/^[A-Z][A-Z0-9_]*=$/);
    }
  });
});

describe(".gitignore", () => {
  const ignore = read(".gitignore").split("\n");

  it("ignores local environment files but keeps the example", () => {
    expect(ignore).toContain(".env");
    expect(ignore).toContain(".env.*");
    expect(ignore).toContain("!.env.example");
  });
});
