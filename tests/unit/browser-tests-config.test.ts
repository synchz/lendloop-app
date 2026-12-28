import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * REQ-044: how the browser tests are wired. The browser tests themselves run in
 * Playwright (npm run test:e2e, test:a11y, test:e2e:clerk); this file runs in Vitest and
 * checks the wiring: the scripts, that Vitest never picks a Playwright spec up, that
 * the keyless app is forced, and that the real-Clerk entry point fails, with names
 * only, when its settings are missing.
 */

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

function filesUnder(dir: string): string[] {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split("\\").join("/"));
}

const CLERK_SETTINGS = [
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "CLERK_SECRET_KEY",
  "NEXT_PUBLIC_CONVEX_URL",
  "LENDLOOP_E2E_USER_EMAIL",
  "LENDLOOP_E2E_USER_PASSWORD",
  "LENDLOOP_E2E_OWNER_EMAIL",
  "LENDLOOP_E2E_OWNER_PASSWORD",
  "LENDLOOP_E2E_ADMIN_EMAIL",
  "LENDLOOP_E2E_ADMIN_PASSWORD",
];

// Every file of the real Clerk journeys: the specs and their support module.
const CLERK_FILES = filesUnder("tests/e2e/clerk").filter((file) => file.endsWith(".ts"));

function runClerkScript(settings: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of CLERK_SETTINGS) delete env[name];
  const result = spawnSync(process.execPath, [join(root, "scripts", "e2e-clerk.mjs")], {
    cwd: root,
    encoding: "utf8",
    env: { ...env, ...settings },
    timeout: 30_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("package.json scripts", () => {
  const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;

  it("runs the critical journeys, the accessibility checks and the real Clerk journeys", () => {
    expect(scripts["test:e2e"]).toBe("playwright test --project=e2e");
    expect(scripts["test:a11y"]).toBe("playwright test --project=accessibility");
    expect(scripts["test:e2e:clerk"]).toBe("node scripts/e2e-clerk.mjs");
  });

  it("does not run a Playwright spec through the unit or Convex scripts", () => {
    for (const name of ["test:unit", "test:convex", "test:integration"]) {
      expect(scripts[name], name).not.toMatch(/e2e|accessibility|playwright/);
    }
  });
});

describe("Vitest never picks up a Playwright spec", () => {
  const config = read("vitest.config.mts");
  const include = config.slice(config.indexOf("include:"), config.indexOf("],", config.indexOf("include:")));

  it("does not list the browser test folders or a spec file pattern", () => {
    expect(include).not.toMatch(/e2e|accessibility|\.spec\./);
  });

  it("keeps every browser test file named .spec.ts or support.ts, never .test.ts", () => {
    const files = [...filesUnder("tests/e2e"), ...filesUnder("tests/accessibility")];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file, file).not.toMatch(/\.test\.[cm]?[jt]sx?$/);
      expect(file, file).toMatch(/(\.spec|\/support)\.ts$/);
    }
  });
});

describe("playwright.config.ts", () => {
  const config = read("playwright.config.ts");

  it("uses the installed Chrome, headless, with one worker, and downloads no browser", () => {
    expect(config).toContain('channel: "chrome"');
    expect(config).toContain("headless: true");
    expect(config).toContain("workers: 1");
    expect(config).not.toMatch(/playwright install|browserType\.launch|executablePath/);
  });

  it("starts the built app on a free port and never reuses a running server", () => {
    expect(config).toContain("npx next build && npx next start");
    expect(config).toContain("reuseExistingServer: false");
    expect(config).toContain("s.listen(0,");
  });

  it("forces every Clerk and Convex setting empty for the keyless run", () => {
    for (const name of [
      "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
      "CLERK_SECRET_KEY",
      "CLERK_JWT_ISSUER_DOMAIN",
      "NEXT_PUBLIC_CLERK_SIGN_IN_URL",
      "NEXT_PUBLIC_CONVEX_URL",
    ]) {
      expect(config, name).toMatch(new RegExp(`${name}: ""`));
    }
  });

  it("keeps the Clerk journeys out of the keyless projects and in their own project", () => {
    expect(config).toContain('testIgnore: ["**/clerk/**"]');
    expect(config).toMatch(/name: "clerk", testDir: "\.\/tests\/e2e\/clerk"/);
  });

  it("has no test bypass: no testing token, no stored session, no header or cookie that signs a visitor in", () => {
    expect(CLERK_FILES).toContain("tests/e2e/clerk/journeys.spec.ts");
    for (const file of ["playwright.config.ts", "scripts/e2e-clerk.mjs", ...CLERK_FILES]) {
      expect(read(file), file).not.toMatch(/testing[-_ ]?token|__clerk_testing|storageState|addCookies|setExtraHTTPHeaders/i);
    }
  });
});

describe("npm run test:e2e:clerk without settings", () => {
  it("exits with 1 and names every missing setting", () => {
    const result = runClerkScript({});
    expect(result.status).toBe(1);
    expect(result.output).toContain("test:e2e:clerk not run");
    for (const name of CLERK_SETTINGS) expect(result.output, name).toContain(name);
  });

  it("does not skip and does not report a pass", () => {
    const { output, status } = runClerkScript({});
    expect(status).not.toBe(0);
    expect(output).not.toMatch(/\bpassed\b|\bok\b|skipped/i);
  });

  it("names only what is missing and never prints a value that is set", () => {
    const result = runClerkScript({
      LENDLOOP_E2E_USER_EMAIL: "synthetic-user-value",
      LENDLOOP_E2E_ADMIN_EMAIL: "synthetic-admin-value",
      NEXT_PUBLIC_CONVEX_URL: "synthetic-url-value",
    });
    expect(result.status).toBe(1);
    expect(result.output).not.toContain("synthetic-user-value");
    expect(result.output).not.toContain("synthetic-admin-value");
    expect(result.output).not.toContain("synthetic-url-value");
    const missing = result.output.split("Missing settings (names only):")[1] ?? "";
    for (const name of ["LENDLOOP_E2E_USER_PASSWORD", "LENDLOOP_E2E_ADMIN_PASSWORD", "CLERK_SECRET_KEY"]) {
      expect(missing, name).toContain(name);
    }
    // The settings that are present are not listed as missing.
    for (const name of ["LENDLOOP_E2E_USER_EMAIL", "LENDLOOP_E2E_ADMIN_EMAIL", "NEXT_PUBLIC_CONVEX_URL"]) {
      expect(missing, name).not.toContain(name);
    }
  });

  it("treats a blank setting as missing", () => {
    const blank = Object.fromEntries(CLERK_SETTINGS.map((name) => [name, "   "]));
    const result = runClerkScript(blank);
    expect(result.status).toBe(1);
    for (const name of CLERK_SETTINGS) expect(result.output, name).toContain(name);
  });

  it("lists the test user settings in .env.example by name only", () => {
    const names = read(".env.example")
      .split("\n")
      .filter((line) => /^[A-Z]/.test(line))
      .map((line) => line.split("=")[0]);
    for (const name of CLERK_SETTINGS.filter((setting) => setting.startsWith("LENDLOOP_E2E_"))) {
      expect(names, name).toContain(name);
    }
  });
});

describe("the real Clerk journeys read their credentials from the environment only", () => {
  const sources = CLERK_FILES.map((file) => ({ file, text: read(file) }));

  it("uses only the settings the entry point checks, and every test user setting is used", () => {
    const used = new Set(
      sources.flatMap(({ text }) => [...text.matchAll(/"(LENDLOOP_E2E_[A-Z_]+)"/g)].map((match) => match[1])),
    );
    expect(used.size).toBeGreaterThan(0);
    for (const name of used) expect(CLERK_SETTINGS, name).toContain(name);
    for (const name of CLERK_SETTINGS.filter((setting) => setting.startsWith("LENDLOOP_E2E_"))) {
      expect(used, name).toContain(name);
    }
  });

  it("holds no literal address or credential", () => {
    for (const { file, text } of sources) {
      expect(text, file).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(text, file).not.toMatch(/fill\(\s*["'`]/);
    }
  });

  it("never prints a setting: no console output and no setting value in a step title or message", () => {
    for (const { file, text } of sources) {
      expect(text, file).not.toMatch(/console\.|process\.stdout|process\.stderr|test\.info\(\)\.annotations/);
      expect(text, file).not.toMatch(/\$\{\s*process\.env/);
    }
  });

  it("names a missing setting in the failure, and never skips", () => {
    const support = read("tests/e2e/clerk/support.ts");
    expect(support).toMatch(/throw new Error\(`\$\{name\} is not set/);
    for (const { file, text } of sources) {
      expect(text, file).not.toMatch(/test\.skip|test\.fixme|\.skip\(|testInfo\.skip/);
    }
  });
});
