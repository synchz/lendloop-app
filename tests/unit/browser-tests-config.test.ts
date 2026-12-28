import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { liveKeySettings, playwrightEnvironment } from "../../scripts/e2e-clerk.mjs";

/*
 * REQ-044: how the browser tests are wired. The browser tests themselves run in
 * Playwright (npm run test:e2e, test:a11y, test:e2e:clerk); this file runs in Vitest and
 * checks the wiring: the scripts, that Vitest never picks a Playwright spec up, that
 * the keyless app is forced, that the real-Clerk entry point fails, with names only,
 * when its settings are missing or a live Clerk key is set, that it starts Playwright
 * with PLAYWRIGHT_NO_COPY_PROMPT=1 and removes test-results after every run, and that
 * signInAs uses no locator assertion while credentials are on the sign-in form.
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

// The two Clerk key settings, and synthetic key values built from parts, so the source
// holds no key-shaped literal and no key setting next to a value.
const [PUBLISHABLE_KEY_SETTING, SECRET_KEY_SETTING] = CLERK_SETTINGS;
const keyValue = (type: string, kind: string) => [type, kind, "synthetic"].join("_");

describe("npm run test:e2e:clerk refuses a live Clerk key", () => {
  it("names both key settings when both hold a live key", () => {
    const env = Object.fromEntries([
      [PUBLISHABLE_KEY_SETTING, keyValue("pk", "live")],
      [SECRET_KEY_SETTING, keyValue("sk", "live")],
    ]);
    expect(liveKeySettings(env)).toEqual([PUBLISHABLE_KEY_SETTING, SECRET_KEY_SETTING]);
  });

  it("names only the setting that holds a live key", () => {
    const publishableOnly = Object.fromEntries([
      [PUBLISHABLE_KEY_SETTING, keyValue("pk", "live")],
      [SECRET_KEY_SETTING, keyValue("sk", "test")],
    ]);
    expect(liveKeySettings(publishableOnly)).toEqual([PUBLISHABLE_KEY_SETTING]);
    const secretOnly = Object.fromEntries([
      [PUBLISHABLE_KEY_SETTING, keyValue("pk", "test")],
      [SECRET_KEY_SETTING, `  ${keyValue("sk", "live")}`],
    ]);
    expect(liveKeySettings(secretOnly)).toEqual([SECRET_KEY_SETTING]);
  });

  it("accepts development keys, and unset or blank keys", () => {
    const development = Object.fromEntries([
      [PUBLISHABLE_KEY_SETTING, keyValue("pk", "test")],
      [SECRET_KEY_SETTING, keyValue("sk", "test")],
    ]);
    expect(liveKeySettings(development)).toEqual([]);
    expect(liveKeySettings({})).toEqual([]);
    const blank = Object.fromEntries([
      [PUBLISHABLE_KEY_SETTING, "   "],
      [SECRET_KEY_SETTING, ""],
    ]);
    expect(liveKeySettings(blank)).toEqual([]);
  });

  it("returns names only, never a value", () => {
    const env = Object.fromEntries([
      [PUBLISHABLE_KEY_SETTING, keyValue("pk", "live")],
      [SECRET_KEY_SETTING, keyValue("sk", "live")],
    ]);
    for (const entry of liveKeySettings(env)) expect(entry).not.toContain("synthetic");
  });

  it("exits with 1 before anything else and prints the setting names, never the values", () => {
    const result = runClerkScript(
      Object.fromEntries([
        [PUBLISHABLE_KEY_SETTING, keyValue("pk", "live")],
        [SECRET_KEY_SETTING, keyValue("sk", "live")],
        ["NEXT_PUBLIC_CONVEX_URL", "synthetic-url-value"],
      ]),
    );
    expect(result.status).toBe(1);
    expect(result.output).toContain("test:e2e:clerk not run");
    expect(result.output).toContain("a live Clerk key is set");
    const named = result.output.split("Settings holding a live key (names only):")[1] ?? "";
    expect(named).toContain(PUBLISHABLE_KEY_SETTING);
    expect(named).toContain(SECRET_KEY_SETTING);
    expect(named).not.toContain("NEXT_PUBLIC_CONVEX_URL");
    expect(result.output).not.toContain("synthetic");
    expect(result.output).not.toContain("Missing settings");
    expect(result.output).not.toMatch(/\bpassed\b|\bok\b|skipped/i);
  });
});

describe("npm run test:e2e:clerk keeps credentials out of what a failed run leaves behind", () => {
  it("sets PLAYWRIGHT_NO_COPY_PROMPT to 1 and the clerk mode, and keeps the rest of the environment", () => {
    const env = playwrightEnvironment({ PATH: "/synthetic/bin" });
    expect(env.PLAYWRIGHT_NO_COPY_PROMPT).toBe("1");
    expect(env.LENDLOOP_E2E_MODE).toBe("clerk");
    expect(env.PATH).toBe("/synthetic/bin");
  });

  it("sets PLAYWRIGHT_NO_COPY_PROMPT to 1 even when the environment holds another value", () => {
    const env = playwrightEnvironment(
      Object.fromEntries([
        ["PLAYWRIGHT_NO_COPY_PROMPT", "0"],
        ["LENDLOOP_E2E_MODE", "keyless"],
      ]),
    );
    expect(env.PLAYWRIGHT_NO_COPY_PROMPT).toBe("1");
    expect(env.LENDLOOP_E2E_MODE).toBe("clerk");
  });

  it("does not change the environment it is given", () => {
    const source: Record<string, string> = { PATH: "/synthetic/bin" };
    playwrightEnvironment(source);
    expect(source).toEqual({ PATH: "/synthetic/bin" });
  });

  it("passes that environment to the one Playwright process the script starts", () => {
    const script = read("scripts/e2e-clerk.mjs");
    expect(script).toContain('PLAYWRIGHT_NO_COPY_PROMPT: "1"');
    expect(script.match(/spawnSync\(/g)).toHaveLength(1);
    expect(script).toMatch(
      /spawnSync\([^)]*\[cli, "test", "--project=clerk"\],\s*\{[^}]*env: playwrightEnvironment\(process\.env\)/,
    );
  });

  it("is named next to trace, video and screenshot in playwright.config.ts", () => {
    const config = read("playwright.config.ts");
    expect(config).toContain("PLAYWRIGHT_NO_COPY_PROMPT=1 in scripts/e2e-clerk.mjs");
    expect(config.indexOf("PLAYWRIGHT_NO_COPY_PROMPT")).toBeLessThan(config.indexOf('trace: "off"'));
  });

  it("removes test-results in a finally block after the Playwright run, passed or failed", () => {
    const script = read("scripts/e2e-clerk.mjs");
    const run = script.indexOf("spawnSync(process.execPath");
    expect(run).toBeGreaterThan(-1);
    const tryAt = script.lastIndexOf("try {", run);
    const finallyAt = script.indexOf("} finally {", run);
    expect(tryAt, "the Playwright run is inside a try block").toBeGreaterThan(-1);
    expect(script.slice(tryAt, run), "nothing but the run opens the try block").not.toMatch(/\}/);
    expect(finallyAt, "the try block has a finally block").toBeGreaterThan(run);
    const cleanup = script.slice(finallyAt, script.indexOf("\n  }\n", finallyAt));
    expect(cleanup).toMatch(
      /rmSync\(\s*resolve\(\s*fileURLToPath\(import\.meta\.url\),\s*"\.\.\/\.\.\/test-results"\s*\),\s*\{\s*recursive: true,\s*force: true\s*\}\s*\)/,
    );
  });
});

describe("signInAs uses no locator assertion while credentials are on the sign-in form", () => {
  const support = read("tests/e2e/clerk/support.ts");
  const start = support.indexOf("export async function signInAs(");
  const end = support.indexOf("\n}\n", start);
  const body = support.slice(start, end);

  it("has no expect( between the first fill(setting( and the wait for /dashboard", () => {
    expect(start).toBeGreaterThan(-1);
    const firstFill = body.indexOf("fill(setting(");
    const dashboardWait = body.lastIndexOf('waitForURL("**/dashboard"');
    expect(firstFill, "signInAs fills a setting").toBeGreaterThan(-1);
    expect(dashboardWait, "signInAs waits for /dashboard after the first fill").toBeGreaterThan(firstFill);
    expect(body.slice(firstFill, dashboardWait)).not.toContain("expect(");
  });

  it("leaves the sign-in form before failing, and checks the dashboard only after reaching it", () => {
    const firstFill = body.indexOf("fill(setting(");
    const tryAt = body.indexOf("try {");
    const catchAt = body.indexOf("} catch {");
    const dashboardWait = body.lastIndexOf('waitForURL("**/dashboard"');
    expect(tryAt).toBeGreaterThan(-1);
    expect(tryAt).toBeLessThan(firstFill);
    expect(catchAt).toBeGreaterThan(dashboardWait);
    const handler = body.slice(catchAt, body.indexOf("expect(dashboard).toBeVisible()"));
    expect(handler).toContain('page.goto("about:blank")');
    expect(handler).toMatch(/throw new Error\(`signInAs\(\$\{user\}\) did not reach \/dashboard`\)/);
    expect(body.indexOf("expect(dashboard).toBeVisible()")).toBeGreaterThan(catchAt);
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
